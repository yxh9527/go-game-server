import type { PlayerSession } from "../../../../shared/types";
import type { TableIO, GameSend } from "../../core/game-types";
import type { HundredBet } from "../../core/hundred/types";
import type {
  BaccaratTable,
  BaccaratSettings,
  BaccaratRoadEntry,
  BaccaratResult,
  BaccaratPayoutAdapter,
} from "./types";
import { PUSH } from "../../messages";
import { settleCardBets, reserveCardBets, reserveCardBetsAsync } from "../../core/hundred/card-shoe/payout";
import { commitShoeHand, finishShoeHand } from "../../core/hundred/card-shoe/fair-proof";
import { openWagerWindow } from "../../core/hundred/wager-window";
import { beginPublicRound } from "../../../../shared/public-round";
import { cutDeck, makeDeck, shuffle } from "../../core/cards/deck";
import { baccaratValue, drawBaccarat, winningAreas, winningOdds, pointStages, supplyState } from "./rules";
import config from "./config";
import * as pricing from "./odds";
import * as history from "./history";
import * as owner from "./table-owner";
import * as bankers from "../../core/hundred/banker";
import { walletOf } from "../../wallet/index";
import { usesLottery } from "../../core/hundred/finance";
import {
  applyBaccaratDecision,
  buildBaccaratBankerCandidates,
  buildBaccaratCandidates,
  decisionFromLoseCandidate,
  ensureReservedOrForceLose,
  hasHumanBanker,
  hasHumanBets,
} from "../../core/control/hundred/index";

const gameConfig: BaccaratSettings = config;

export function currentOdds(rawTable: BaccaratTable) {
  const table = rawTable;
  return (
    table.preparedHand?.areaOdds ||
    table.lastResult?.areaOdds ||
    pricing.configuredOdds(table.config)
  );
}

export function roadSnapshot(rawTable: BaccaratTable) {
  const table = rawTable;
  return {
    1: Array.isArray(table.ways[1]) ? { max: 104, ways: table.ways[1] } : table.ways[1],
    9:
      Array.isArray(table.ways[9]) || !table.ways[9] ? { type: 16384, roundNum: 0 } : table.ways[9],
  };
}

export function prepareHand(io: TableIO, rawTable: BaccaratTable) {
  const table = rawTable;
  if (table.preparedHand) return table.preparedHand;
  const config = table.config;
  const cards = table.deck.slice(table.deckPos);
  if (cards.length < 6) throw new Error("Baccarat shoe must be shuffled before dealing");
  const dealt = drawBaccarat(table.deck, table.deckPos);
  const areaOdds =
    table.playMode === 3
      ? pricing.brightOdds(cards, { other: dealt.player[0], banker: dealt.banker[0] }, config)
      : pricing.configuredOdds(config);
  table.preparedHand = { ...dealt, start: table.deckPos, areaOdds };
  table.controlNaturalSnapshot = null;
  // Fair proof commits once after cycle4 control finalizes the hand.
  table.supplyState = 1;
  table.otherSupply = false;
  table.totalBetsByArea = table.totalBetsByArea.map((row) => ({
    ...row,
    oddsList: areaOdds[row.areaId].oddsList.slice(),
  }));
  return table.preparedHand;
}

export function phasesFor(rawTable: BaccaratTable) {
  const table = rawTable;
  const config = table.config,
    mode = table.playMode,
    rules = config.modes[mode];
  const peek = mode === 3 ? config.brightPeekSeconds : config.peekSeconds;
  const phases = [
    ...(rules.openingDeal ? [rules.openingDeal] : []),
    {
      state: 2,
      cycle: 0,
      seconds: rules.tableOwner ? owner.privilege(table).activeBetTime : rules.betSeconds,
    },
    { state: 3, cycle: 3, seconds: 1 },
    {
      state: 4,
      cycle: 4,
      seconds:
        mode === 2 || table.baccaratFlying
          ? 3
          : rules.tableOwner &&
              owner.snapshot(table).hostActive &&
              owner.privilege(table).activePeekTime > 0
            ? owner.privilege(table).activePeekTime * owner.betAreas(table).length + 3
            : mode === 1 || mode === 3
              ? peek + 3
              : 7,
    },
    ...(mode === 1 || mode === 3 || rules.tableOwner
      ? [
          {
            state: 9,
            cycle: 90,
            seconds:
              (mode === 3
                ? config.brightPeekSeconds
                : rules.tableOwner
                  ? Math.max(0, owner.privilege(table).activePeekTime)
                  : config.supplyPeekSeconds) + 3,
            skip:
              table.supplyState === 1 ||
              (rules.tableOwner &&
                (!owner.snapshot(table).hostActive || owner.privilege(table).activePeekTime < 0)),
          },
          {
            state: 9,
            cycle: 91,
            seconds:
              (mode === 3
                ? config.brightPeekSeconds
                : rules.tableOwner
                  ? Math.max(0, owner.privilege(table).activePeekTime)
                  : config.supplyPeekSeconds) + 3,
            skip:
              table.supplyState !== 3 ||
              (rules.tableOwner &&
                (!owner.snapshot(table).hostActive || owner.privilege(table).activePeekTime < 0)),
          },
        ]
      : []),
    { state: 6, cycle: 6, seconds: config.settleSeconds },
    { state: 7, cycle: 7, seconds: 1 },
    { state: 8, cycle: 80, seconds: config.shuffleSeconds, skip: !needsShuffle(table) },
    { state: 0, cycle: 8, seconds: 1 },
  ];
  return phases;
}

function needsShuffle(table: BaccaratTable) {
  return Boolean(
    table.shuffleRequested ||
    table.deckPos >= table.cutIndex ||
    table.deck.length - table.deckPos < table.config.reshuffleAt,
  );
}

function shuffleShoe(io: TableIO, table: BaccaratTable) {
  Object.assign(table, cutDeck(makeShoe(table.config.decks)));
  table.deckPos = 0;
  const card = table.deck[0],
    point = baccaratValue(card) || 10;
  table.deckPos = point + 1;
  table.totalCardsNum = table.deck.length;
  table.remainCardsNum = table.deck.length - table.deckPos;
  table.collectCardCount = table.dealCardCount = table.dealRealCount = table.deckPos;
  table.ways = { 1: [], 9: [] };
  table.cardColor = (table.cardColor || 0) ^ 1;
  table.shuffleRequested = false;
  table.shoeHands = 0;
  table.lastResult = null;
  table.preparedHand = null;
  table.controlNaturalSnapshot = null;
  io.broadcast(PUSH.SHUFFLING_POKERS, {
    roomType: table.roomType,
    roomId: table.roomId,
    cardColor: table.cardColor,
    cutIndex: table.cutIndex,
    cutCardIndex: table.cutCardIndex,
    card,
    point,
  });
}

export function emptyAreas(odds: Readonly<Record<number, number>> | undefined) {
  return Array.from({ length: 9 }, (_, i) => ({
    areaId: i + 1,
    total: 0,
    oddsList: oddsList(i + 1, odds),
  }));
}

function oddsList(areaId: number, odds: Readonly<Record<number, number>> | undefined) {
  if (gameConfig.sideOdds[areaId])
    return gameConfig.sideOdds[areaId].map((n) => Math.round(n * 100));
  const n = Math.round(((odds || gameConfig.odds)[areaId] || 1) * 100);
  return [n];
}

export function makeShoe(decks: number) {
  const cards: number[] = [];
  for (let i = 0; i < decks; i += 1) {
    cards.push(...makeDeck());
  }
  return shuffle(cards);
}

export function baccaratConf(rawTable: BaccaratTable) {
  const table = rawTable;
  const cfg = table.config;
  return {
    roomType: cfg.confRoomType,
    brbjlParams: {
      gameName: cfg.modes[table.playMode].name,
      gameRoomConfigId: Number(table.cfg?.game_room_config_id || cfg.defaultConfigId),
      maxBet: Number(table.cfg?.hundred_max_bet || cfg.defaultMaxBet),
      roomIndex: table.roomIndex,
      betAreaOdds: currentOdds(table),
    },
    hundredSwitch: false,
    gameRoomConfigId: Number(table.cfg?.game_room_config_id || cfg.defaultConfigId),
    playMode: table.playMode,
    roomIndex: table.roomIndex,
  };
}

export const roomConf = baccaratConf;
export function publicState(rawTable: BaccaratTable) {
  const table = rawTable;
  return {
    supplyState: table.supplyState,
    remainCardsNum: table.remainCardsNum,
    cutCardIndex: table.cutCardIndex,
    cutIndex: table.cutIndex,
    collectCardCount: table.collectCardCount,
    dealCardCount: table.dealCardCount,
    dealRealCount: table.dealRealCount,
    otherSupply: Boolean(table.otherSupply),
    ...(table.playMode === 3 && table.preparedHand && !table.fairPersistence?.pending.size
      ? {
          otherShowPoker: [table.preparedHand.player[0]],
          bankerShowPoker: [table.preparedHand.banker[0]],
        }
      : {}),
  };
}

export function enterSnapshot(rawTable: BaccaratTable, session: PlayerSession) {
  const table = rawTable;
  const conf = baccaratConf(table),
    mine = table.playerBets.get(Number(session.userId)) || [];
  const betAreaOdds = currentOdds(table);
  const result = table.state >= 4 ? table.lastResult : null;
  return {
    roomType: table.roomType,
    state: table.state,
    roomId: table.roomId,
    inning: table.inning,
    playerId: Number(session.userId),
    playMode: table.playMode,
    roomIndex: table.roomIndex,
    countDown: Math.max(0, (table.phaseEndsAt || Date.now() + 25000) - Date.now()),
    hundredParams: { ...conf.brbjlParams, betAreaOdds },
    areaOdds: betAreaOdds,
    ownBets: Object.fromEntries(mine.map((bet) => [bet.areaId, { ...bet }])),
    cardColor: table.cardColor || 0,
    playerNum: table.people,
    realScore: result?.settlements?.get(Number(session.userId))?.realScore || 0,
    otherSupply: Boolean(table.otherSupply),
    ...owner.snapshot(table),
    ...(table.playMode === 3 && table.preparedHand && !table.fairPersistence?.pending.size
      ? {
          otherShowPoker: [table.preparedHand.player[0]],
          bankerShowPoker: [table.preparedHand.banker[0]],
        }
      : {}),
    ...(result
      ? {
          showdownPokers: { other: result.player, banker: result.banker },
          showdownPoints: { other: pointStages(result.player), banker: pointStages(result.banker) },
          winningAreas: result.areas,
          showdownTypes: { other: result.p, banker: result.b },
          areaWinningScores:
            result.settlements?.get(Number(session.userId))?.areaWinningScores || {},
        }
      : {}),
    totalCardsNum: table.totalCardsNum,
    remainCardsNum: table.remainCardsNum,
    cutCardIndex: table.cutCardIndex,
    cutIndex: table.cutIndex,
    collectCardCount: table.collectCardCount,
    dealCardCount: table.dealCardCount,
    dealRealCount: table.dealRealCount,
    supplyState: table.supplyState,
    totalBetsByArea: Object.fromEntries(
      table.totalBetsByArea.map((row) => [row.areaId, row.total]),
    ),
    ways: roadSnapshot(table),
    points: session.wallet,
    myBets: table.playerBets.get(session.userId!) || [],
  };
}

export function onBaccaratJoin(send: GameSend, rawTable: BaccaratTable) {
  const table = rawTable;
  send(PUSH.ROOM_TYPE_RESULT, {
    roomId: table.roomId,
    roomType: table.roomType,
    conf: baccaratConf(table),
  });
}

export function onBaccaratRooms(
  send: GameSend,
  tables: readonly Pick<BaccaratTable, "roomId" | "roomIndex" | "roomType" | "people">[],
) {
  send(
    PUSH.GR_GET_ALL_ROOMS_RES,
    tables.map((item) => ({
      roomId: item.roomId,
      roomIndex: item.roomIndex,
      roomType: item.roomType,
      totalPeople: item.people,
    })),
  );
}

export function onBaccaratEnter(send: GameSend, table: BaccaratTable, session: PlayerSession) {
  send(PUSH.ENTER_RESPONSE, enterSnapshot(table, session));
}

export function applyCycle(io: TableIO, rawTable: BaccaratTable, cycle: number) {
  const table = rawTable;
  if (cycle === 0 || cycle === 1) {
    beginPublicRound(table, table.inning);
    table.state = cycle === 1 ? 1 : 2;
    if (cycle === 0) openWagerWindow(table);
    prepareHand(io, table);
  } else if (cycle === 3) {
    table.state = 3;
    bankers.lock(
      table,
      table.preparedHand || prepareHand(io, table),
      table.config.bankerAreas,
      currentOdds(table),
    );
    bankers.registerFinance(io, table);
    bankers.push(io, table, table.config.bankerAreas);
  } else if (cycle === 4) {
    if (table.lastResult) return;
    table.state = 4;
    if (!table.preparedHand && table.remainCardsNum < table.config.reshuffleAt) {
      Object.assign(table, cutDeck(makeShoe(table.config.decks)));
      table.deckPos = 0;
      table.remainCardsNum = table.deck.length;
    }
    const natural = table.preparedHand || prepareHand(io, table);
    let dealt = natural;
    const commitFinalHand = (finalDealt: typeof dealt) => {
      commitShoeHand(
        io,
        table,
        table.deck,
        finalDealt.start,
        [
          "other_1",
          "other_2",
          "banker_1",
          "banker_2",
          ...(finalDealt.player.length === 3 ? ["other_3"] : []),
          ...(finalDealt.banker.length === 3 ? ["banker_3"] : []),
        ],
        table.cutIndex,
      );
    };
    const setLastResult = (finalDealt: typeof dealt) => {
      const { areas, p, b } = winningAreas(finalDealt.player, finalDealt.banker);
      table.supplyState = supplyState(finalDealt.player, finalDealt.banker);
      table.lastResult = {
        player: finalDealt.player,
        banker: finalDealt.banker,
        areas,
        p,
        b,
        areaOdds: finalDealt.areaOdds,
      };
      return { areas, p, b };
    };
    const publishShowdown = (finalDealt: typeof dealt) => {
      table.deckPos = finalDealt.next;
      table.dealCardCount += finalDealt.player.length + finalDealt.banker.length;
      table.dealRealCount = table.dealCardCount;
      table.remainCardsNum = table.deck.length - table.deckPos;
      const scored = table.lastResult
        ? {
            areas: table.lastResult.areas,
            p: table.lastResult.p,
            b: table.lastResult.b,
          }
        : setLastResult(finalDealt);
      table.shoeHands = (table.shoeHands || 0) + 1;
      table.ways[1] = [
        { winArea: scored.areas.slice(), isLiPai: false, p: scored.p, b: scored.b },
        ...(table.ways[1] as BaccaratRoadEntry[]),
      ].slice(0, 104);
      io.broadcast(PUSH.SHOWDOWN_POKERS, {
        roomType: table.roomType,
        roomId: table.roomId,
        showdownPokers: { other: finalDealt.player, banker: finalDealt.banker },
        showdownPoints: {
          other: pointStages(finalDealt.player),
          banker: pointStages(finalDealt.banker),
        },
        winningAreas: scored.areas,
        ...owner.snapshot(table),
        showdownTypes: { other: scored.p, banker: scored.b },
        realScore: 0,
        areaWinningScores: {},
        remainCardsNum: table.remainCardsNum,
        cutIndex: table.cutIndex,
      });
    };
    const reveal = (finalDealt: typeof dealt) => {
      commitFinalHand(finalDealt);
      setLastResult(finalDealt);
      reserveCardBets(io, table, payoutAdapter(table));
      publishShowdown(finalDealt);
    };
    const humanBets = hasHumanBets(table, io);
    const humanBanker = hasHumanBanker(table);
    // Product: PrePay natural/current first; only force-lose rewrite on failure; then commit.
    // Rule 1: human banker + human bets → PrePay only (no force-lose rewrite).
    if (usesLottery(walletOf(io), table) && (humanBets || humanBanker)) {
      return (async () => {
        const log = (io as { log?: { error?(...args: unknown[]): void } }).log;
        const skipForceLose = humanBanker && humanBets;
        await ensureReservedOrForceLose({
          tryReserve: async () => {
            setLastResult(dealt);
            await reserveCardBetsAsync(io, table, payoutAdapter(table));
          },
          forceLose: () => {
            if (skipForceLose) {
              setLastResult(dealt);
              return;
            }
            const lose = humanBanker
              ? buildBaccaratBankerCandidates(table, natural).find((c) => c.id === "lose")
              : buildBaccaratCandidates(table, natural, io).find((c) => c.id === "lose");
            if (lose) {
              dealt = applyBaccaratDecision(io, table, natural, decisionFromLoseCandidate(lose));
            } else {
              log?.error?.(
                "Baccarat PrePay failed; no lose candidate, keeping natural",
              );
            }
            setLastResult(dealt);
          },
          log,
          context: humanBanker && !humanBets
            ? "Baccarat PrePay failed once; forcing banker-lose without retry"
            : "Baccarat PrePay failed once; forcing PLAYER_LOSE without retry",
        });
        // Commit after PrePay/forceLose so the proof matches final cards.
        commitFinalHand(dealt);
        setLastResult(dealt);
        publishShowdown(dealt);
      })();
    }
    reveal(dealt);
  } else if (cycle === 90 || cycle === 91) {
    table.state = 9;
    table.otherSupply = cycle === 91;
  } else if (cycle === 5) {
    // Legacy direct callers may mark comparison; it must never reopen bets.
    table.state = 5;
  } else if (cycle === 6) {
    table.state = 6;
    const result = table.lastResult;
    if (!result) return;
    return (result.settlementTask ||= Promise.resolve(settleBets(io, table))
      .then(() => {
        const dealt = table.preparedHand;
        if (dealt && result.settled) finishShoeHand(io, table, dealt.start, dealt.next);
      })
      .finally(() => {
        result.settlementTask = null;
      }));
  } else if (cycle === 7) {
    table.state = 7;
    table.collectCardCount = table.dealCardCount;
  } else if (cycle === 80) {
    table.state = 8;
    shuffleShoe(io, table);
  } else if (cycle === 8) {
    if (table.lastResult && !table.lastResult.settled)
      throw new Error("Cannot discard unsettled baccarat bets");
    table.state = 0;
    table.inning += 1;
    table.totalBetsByArea = emptyAreas(table.config.odds);
    table.playerBets.clear();
    table.lastResult = null;
    table.preparedHand = null;
    table.controlNaturalSnapshot = null;
    table.baccaratFlying = false;
    owner.beforeRound(io, table);
  } else {
    throw new Error("Unsupported baccarat cycle: " + cycle);
  }
}

export function tickBaccarat(io: TableIO, rawTable: BaccaratTable) {
  const table = rawTable;
  table.tick += 1;
  applyCycle(io, table, table.tick % table.config.tickCycle);
  io.broadcast(PUSH.GAME_STATE, {
    state: table.state,
    inning: table.inning,
    supplyState: table.supplyState,
    remainCardsNum: table.remainCardsNum,
    cutIndex: table.cutIndex,
    collectCardCount: table.collectCardCount,
    dealCardCount: table.dealCardCount,
    dealRealCount: table.dealRealCount,
  });
}

function payoutAdapter(table: BaccaratTable): BaccaratPayoutAdapter {
  return {
    calculate(table: BaccaratTable, result: BaccaratResult, mine: readonly HundredBet[]) {
      const areaWinningScores: Record<number, number> = {},
        betOdds: Record<number, number> = {};
      let realScore = 0,
        stake = 0;
      for (const bet of mine) {
        const tier =
          bet.areaId === 6
            ? result.banker.length - 2
            : bet.areaId === 7
              ? result.player.length - 2
              : bet.areaId === 8
                ? result.player.length + result.banker.length - 4
                : 0;
        const price =
          result.areaOdds?.[bet.areaId]?.oddsList[tier] ??
          Math.round(winningOdds(bet.areaId, result, table.config) * 100);
        if (!Number.isSafeInteger(price) || price < 0)
          throw new Error("Invalid baccarat payout price");
        const net =
          result.areas.includes(3) && [1, 2].includes(bet.areaId)
            ? 0
            : result.areas.includes(bet.areaId)
              ? Number((BigInt(bet.total) * BigInt(price)) / 100n)
              : -bet.total;
        realScore += net;
        stake += bet.total;
        areaWinningScores[bet.areaId] = net;
        betOdds[bet.areaId] = price / 100;
      }
      return {
        realScore,
        areaWinningScores,
        betOdds,
        payout: stake + realScore,
        credited: false,
        notified: false,
      };
    },
    resultPayload(table: BaccaratTable, result: BaccaratResult) {
      return {
        showdownPokers: { other: result.player, banker: result.banker },
        showdownPoints: { other: pointStages(result.player), banker: pointStages(result.banker) },
        ...owner.snapshot(table),
      };
    },
    snapshot: enterSnapshot,
    record: history.record,
    bankerAreas: table.config.bankerAreas,
  };
}
async function settleBets(io: TableIO, table: BaccaratTable) {
  return settleCardBets(io, table, payoutAdapter(table));
}
