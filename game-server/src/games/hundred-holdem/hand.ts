import type { RoomState } from "../../../../shared/types";
import type { PokerRank } from "../holdem/cards";
import type {
  HundredHoldemTable,
  HundredHoldemHand,
  HundredHoldemRules,
  HundredHoldemVisible,
} from "./types";
import { makeDeck, shuffle, shuffleAndCut } from "../../core/cards/deck";
import { fixedOddsNet } from "../../core/wager";
import { evaluate7, compareRank } from "../holdem/cards";
import { commitShoeHand, finishShoeHand } from "../../core/hundred/card-shoe/fair-proof";
import type { BairenEngineIO, BairenEngineTable, BairenEngineHand } from "../../core/hundred/bairen/types";
const areaIds = Object.freeze([1, 2, 3, 4, 5, 6, 7]);
export const roadSnapshot = (table: RoomState) => (table as unknown as HundredHoldemTable).ways;

function rankCode(rank: PokerRank) {
  return (
    {
      ROYAL_FLUSH: 9,
      STRAIGHT_FLUSH: 8,
      FOUR: 7,
      FULL_HOUSE: 6,
      FLUSH: 5,
      STRAIGHT: 4,
      TRIPS: 3,
      TWO_PAIR: 2,
      PAIR: 1,
      HIGH: 0,
    }[rank.name] ?? 0
  );
}

export function createHand(table: RoomState, rng = Math.random): HundredHoldemHand {
  const { deck, cutCardIndex } = shuffleAndCut(makeDeck(), rng);
  const banker = deck.slice(0, 2),
    player = deck.slice(2, 4),
    board = deck.slice(4, 9);
  const bankerRank = evaluate7([...banker, ...board])!;
  const playerRank = evaluate7([...player, ...board])!;
  const compare = compareRank(playerRank, bankerRank);
  const boardRank = evaluate7(board)!;
  const boardPlays = compare === 0 && compareRank(boardRank, bankerRank) === 0;
  const winner = boardPlays ? "board" : compare > 0 ? "player" : compare < 0 ? "banker" : "tie";
  const winningAreas = winner === "player" ? [1] : winner === "banker" ? [2] : [1, 2];
  const winningRank = winner === "banker" ? bankerRank : playerRank;
  const type = rankCode(winningRank);
  if (type === 0) winningAreas.push(3);
  else if (type === 1) winningAreas.push(4);
  else if (type === 2) winningAreas.push(5);
  else if (type === 3) winningAreas.push(6);
  else winningAreas.push(7);
  return {
    cutCardIndex,
    deck,
    banker,
    player,
    board,
    bankerRank,
    playerRank,
    boardRank,
    winner,
    winningAreas,
    dealt: deck.slice(0, 9),
    publicIndices: new Set<number>(),
    createdAt: 0,
  };
}

export function visibleCards(
  hand: HundredHoldemHand,
  rules: HundredHoldemRules,
): HundredHoldemVisible {
  return {
    bankerCards: rules.privateCards ? hand.banker.slice() : [-1, -1],
    playerCards: rules.privateCards ? hand.player.slice() : [-1, -1],
    publicCards: hand.board.map((card, index) => (index < rules.boardCards ? card : -1)),
  };
}

export function resultCards(hand: HundredHoldemHand) {
  return {
    banker: hand.banker.slice(),
    board: hand.board.slice(),
    player: hand.player.slice(),
  };
}

function outcome(hand: HundredHoldemHand) {
  return {
    winningAreas: hand.winningAreas.slice(),
    tieAreas: hand.winner === "tie" || hand.winner === "board" ? [1, 2] : [],
    lostAreas: areaIds.filter((id) => !hand.winningAreas.includes(id)),
  };
}

export function updateRoads(rawTable: RoomState, hand: HundredHoldemHand) {
  const table = rawTable as unknown as HundredHoldemTable;
  const ways = roadSnapshot(table);
  const type = (hand.winner === "banker" ? hand.bankerRank : hand.playerRank).cardTypeId;
  ways[1].ways = [
    ...ways[1].ways,
    hand.winner === "player" ? 1 : hand.winner === "banker" ? -1 : 0,
  ].slice(-100);
  ways[2].ways = [...ways[2].ways, type].slice(-33);
  table.typeHistory = [...(table.typeHistory || []), Math.min(type, 5)].slice(-100);
  const stats = [1, 2, 3, 4, 5].map((id) =>
    Math.round((100 * table.typeHistory.filter((t) => t === id).length) / table.typeHistory.length),
  );
  ways[3].ways = stats;
  table.boardTypeStats = Object.fromEntries(stats.map((value, i) => [i + 1, value]));
}
export const showdownTypes = (hand: HundredHoldemHand) => ({
  banker: hand.bankerRank.cardTypeId,
  player: hand.playerRank.cardTypeId,
  board: hand.boardRank.cardTypeId,
});
/** Keep publicly visible private/board cards; reshuffle the rest. */
export function resampleHand(
  rawTable: RoomState,
  natural: HundredHoldemHand,
  rng = Math.random,
): HundredHoldemHand {
  const table = rawTable as unknown as HundredHoldemTable;
  const rules = table.rules;
  const keepBanker = rules.privateCards ? natural.banker.slice() : null;
  const keepPlayer = rules.privateCards ? natural.player.slice() : null;
  const keepBoard = natural.board.slice(0, rules.boardCards);
  const known = [...(keepBanker || []), ...(keepPlayer || []), ...keepBoard];
  const pool = shuffle(
    makeDeck().filter((card) => !known.includes(card)),
    rng,
    known.length === 0 ? natural.cutCardIndex : 0,
  );
  let cursor = 0;
  const banker = keepBanker || [pool[cursor++], pool[cursor++]];
  const player = keepPlayer || [pool[cursor++], pool[cursor++]];
  const board = keepBoard.slice();
  while (board.length < 5) board.push(pool[cursor++]);
  const bankerRank = evaluate7([...banker, ...board])!;
  const playerRank = evaluate7([...player, ...board])!;
  const compare = compareRank(playerRank, bankerRank);
  const boardRank = evaluate7(board)!;
  const boardPlays = compare === 0 && compareRank(boardRank, bankerRank) === 0;
  const winner = boardPlays ? "board" : compare > 0 ? "player" : compare < 0 ? "banker" : "tie";
  const winningAreas = winner === "player" ? [1] : winner === "banker" ? [2] : [1, 2];
  const winningRank = winner === "banker" ? bankerRank : playerRank;
  const type = rankCode(winningRank);
  if (type === 0) winningAreas.push(3);
  else if (type === 1) winningAreas.push(4);
  else if (type === 2) winningAreas.push(5);
  else if (type === 3) winningAreas.push(6);
  else winningAreas.push(7);
  const dealt = [...banker, ...player, ...board];
  return {
    deck: [...dealt, ...pool.slice(cursor)],
    banker,
    player,
    board,
    bankerRank,
    playerRank,
    boardRank,
    winner,
    winningAreas,
    dealt,
    publicIndices: new Set<number>(),
    createdAt: natural.createdAt,
    cutCardIndex: natural.cutCardIndex,
    betReserveFactor: natural.betReserveFactor,
    areaOdds: natural.areaOdds,
  };
}

export default {
  areaIds,
  createHand,
  commitFairHand(io: BairenEngineIO, table: BairenEngineTable, hand: BairenEngineHand) {
    const deck = hand.deck;
    if (!deck) return;
    commitShoeHand(io, table, deck, 0, [
      "banker_1", "banker_2", "player_1", "player_2",
      "public_1", "public_2", "public_3", "public_4", "public_5",
    ]);
  },
  finishFairHand(io: BairenEngineIO, table: BairenEngineTable, viewers: readonly number[]) {
    finishShoeHand(io, table, 0, 9, viewers);
  },
  visibleCards,
  resultCards,
  showdownTypes,
  roadSnapshot,
  updateRoads,
  outcome,
  betNet: fixedOddsNet,
  resampleHand,
  emptyCards: () => ({
    bankerCards: [-1, -1],
    playerCards: [-1, -1],
    publicCards: [-1, -1, -1, -1, -1],
  }),
  visibleShowdown: (visible: HundredHoldemVisible) => ({
    banker: visible.bankerCards,
    player: visible.playerCards,
    board: visible.publicCards,
  }),
};
