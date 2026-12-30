import type { PlayerSession } from "../../../../shared/types";
import type { TableIO } from "../../core/game-types";
import type { HundredBet } from "../../core/hundred/types";
import type {
  DragonTigerTable,
  DragonTigerSettings,
  DragonTigerPrices,
  DragonTigerResult,
  DragonTigerRoadEntry,
  DragonTigerPayoutAdapter,
} from "./types";
import { PUSH } from "../../messages";
import { openWagerWindow } from "../../core/hundred/wager-window";
import { beginPublicRound } from "../../../../shared/public-round";
import { cutDeck, makeDeck, shuffle } from "../../core/cards/deck";
import config from "./config";
import { areaIds, point, winningAreas, netScore } from "./rules";
import * as pricing from "./odds";
import * as owner from "../../core/hundred/card-shoe/table-owner";
import * as bankers from "../../core/hundred/banker";
import * as history from "../../core/hundred/card-shoe/history";
import { settleCardBets, reserveCardBets, reserveCardBetsAsync } from "../../core/hundred/card-shoe/payout";
import { commitShoeHand, finishShoeHand } from "../../core/hundred/card-shoe/fair-proof";
import { walletOf } from "../../wallet/index";
import { usesLottery } from "../../core/hundred/finance";
import {
  applyDragonTigerDecision,
  buildDragonTigerBankerCandidates,
  buildDragonTigerCandidates,
  hasHumanBets,
} from "../../core/control/hundred/dragon-tiger-candidates";
import { hasHumanBanker } from "../../core/control/hundred/banker-liability";
import {
  decisionFromLoseCandidate,
  ensureReservedOrForceLose,
} from "../../core/control/hundred/prepay-force-lose";

const gameConfig: DragonTigerSettings = config;

export function makeShoe(decks: number) {
  if (decks !== 1) throw new Error("Dragon-tiger uses exactly one 52-card deck");
  return shuffle(makeDeck());
}
export function emptyAreas(
  odds: Readonly<Record<number, number>> = gameConfig.odds,
  mode: unknown = 0,
) {
  return areaIds(mode).map((areaId) => ({
    areaId,
    total: 0,
    oddsList: [Math.round(Number(odds[areaId] ?? 0) * 100)],
  }));
}
export function currentOdds(rawTable: DragonTigerTable): DragonTigerPrices {
  const table = rawTable;
  const prices =
    table.preparedHand?.areaOdds ||
    table.lastResult?.areaOdds ||
    pricing.configuredOdds(table.config, table.playMode);
  // Native LHD reads decimal odds; the shared ledger keeps integer hundredths.
  // Project old resident hands too, without repricing or mutating frozen quotes.
  return Object.fromEntries(
    Object.entries(prices).map(([id, value]) => [id, { ...value, odds: value.oddsList[0] / 100 }]),
  );
}
export function roadSnapshot(rawTable: DragonTigerTable) {
  const table = rawTable;
  return {
    1: { max: 180, ways: Array.isArray(table.ways[1]) ? table.ways[1] : table.ways[1]?.ways || [] },
    9: { type: 16384, roundNum: 0 },
  };
}
export function prepareHand(io: TableIO, rawTable: DragonTigerTable) {
  const table = rawTable;
  if (table.preparedHand) return table.preparedHand;
  if (table.deck.length - table.deckPos < 2)
    throw new Error("Dragon-tiger shoe must be shuffled before dealing");
  const dragon = table.deck[table.deckPos],
    tiger = table.deck[table.deckPos + 1];
  point(dragon);
  point(tiger);
  const areaOdds =
    table.playMode === 3
      ? pricing.brightOdds(table.deck.slice(table.deckPos), dragon)
      : pricing.configuredOdds(table.config, table.playMode);
  table.preparedHand = { dragon, tiger, next: table.deckPos + 2, areaOdds };
  table.controlNaturalSnapshot = null;
  // Fair proof commits once after cycle4 control finalizes the hand.
  table.totalBetsByArea = emptyAreas(table.config.odds, table.playMode).map((row) => ({
    ...row,
    total: table.totalBetsByArea.find((old) => old.areaId === row.areaId)?.total || 0,
    oddsList: areaOdds[row.areaId].oddsList.slice(),
  }));
  return table.preparedHand;
}
export function publicState(rawTable: DragonTigerTable) {
  const table = rawTable;
  return {
    remainCardsNum: table.remainCardsNum,
    cutCardIndex: table.cutCardIndex,
    cutIndex: table.cutIndex,
    collectCardCount: table.collectCardCount,
    dealCardCount: table.dealCardCount,
    dealRealCount: table.dealRealCount,
    supplyState: 1,
    ...(table.playMode === 3 && table.preparedHand && !table.fairPersistence?.pending.size
      ? {
          bankerShowPoker: [table.preparedHand.dragon],
          bankerCards: [table.preparedHand.dragon],
        }
      : {}),
  };
}
function resultPayload(table: DragonTigerTable, result: DragonTigerResult) {
  return {
    showdownPokers: result.showdownPokers,
    showdownTypes: result.showdownTypes,
    showdownPoints: { dragon: [result.d], tiger: [result.t] },
    lostAreas: areaIds(table.playMode).filter((id) => !result.areas.includes(id)),
    ...owner.snapshot(table),
  };
}
export function roomConf(rawTable: DragonTigerTable) {
  const table = rawTable;
  const cfg = table.config;
  return {
    roomType: cfg.confRoomType,
    gameRoomConfigId: Number(table.cfg.game_room_config_id),
    playMode: table.playMode,
    roomIndex: table.roomIndex,
    hundredSwitch: false,
    brlhdParams: {
      gameName: cfg.modes[table.playMode].name,
      gameRoomConfigId: Number(table.cfg.game_room_config_id),
      maxBet: Number(table.cfg.hundred_max_bet ?? cfg.defaultMaxBet),
      roomIndex: table.roomIndex,
      betAreaOdds: currentOdds(table),
    },
  };
}
export function enterSnapshot(rawTable: DragonTigerTable, session: PlayerSession) {
  const table = rawTable;
  const result = table.lastResult,
    uid = Number(session.userId),
    mine = table.playerBets.get(uid) || [];
  const params = roomConf(table).brlhdParams,
    payment = result?.settlements?.get(uid);
  return {
    roomType: table.roomType,
    roomId: table.roomId,
    playMode: table.playMode,
    roomIndex: table.roomIndex,
    inning: table.inning,
    state: table.state,
    playerId: uid,
    playerNum: table.people,
    points: session.wallet,
    realScore: payment?.realScore || 0,
    countDown: Math.max(0, (table.phaseEndsAt || 0) - Date.now()),
    totalCardsNum: 52,
    ...publicState(table),
    hundredParams: params,
    brlhdParams: params,
    areaOdds: currentOdds(table),
    totalBetsByArea: Object.fromEntries(
      table.totalBetsByArea.map((row) => [row.areaId, row.total]),
    ),
    ownBets: Object.fromEntries(mine.map((bet) => [bet.areaId, { ...bet }])),
    myBets: mine,
    betAreaIds: mine.map((bet) => bet.areaId),
    cardColor: table.cardColor || 0,
    ways: roadSnapshot(table),
    systemInningScore: table.systemInningScore || 0,
    systemTodayTotalScore: table.systemTodayTotalScore || 0,
    ...owner.snapshot(table),
    ...(result
      ? {
          ...resultPayload(table, result),
          winningAreas: result.areas,
          areaWinningScores: payment?.areaWinningScores || {},
        }
      : {}),
  };
}
export function multiRoomSnapshot(table: DragonTigerTable, session: PlayerSession) {
  // Native HundredHaoluRoom treats any showdownPoints as Baccarat other/banker.
  // LHD must take its dragon/tiger showdownTypes branch on all multi-room paths.
  // Main-table owner peek still needs the original dragon/tiger point arrays.
  const { showdownPoints, ...snapshot } = enterSnapshot(table, session);
  return snapshot;
}
const needsShuffle = (table: DragonTigerTable) =>
  table.shuffleRequested ||
  table.deckPos >= table.cutIndex ||
  table.deck.length - table.deckPos < table.config.reshuffleAt;
export function phasesFor(rawTable: DragonTigerTable) {
  const table = rawTable;
  const config = table.config,
    mode = table.playMode,
    rules = config.modes[mode];
  const peek =
    rules.tableOwner && owner.snapshot(table).hostActive
      ? Math.max(0, owner.privilege(table).activePeekTime) * 2
      : [1, 3].includes(mode)
        ? config.peekSeconds
        : 0;
  return [
    ...(rules.openingDeal ? [rules.openingDeal] : []),
    {
      state: 2,
      cycle: 0,
      seconds: rules.tableOwner ? owner.privilege(table).activeBetTime : rules.betSeconds,
    },
    { state: 3, cycle: 3, seconds: 1 },
    { state: 4, cycle: 4, seconds: table.baccaratFlying ? 3 : peek + 5 },
    { state: 6, cycle: 6, seconds: config.settleSeconds },
    { state: 7, cycle: 7, seconds: 1 },
    { state: 8, cycle: 80, seconds: config.shuffleSeconds, skip: !needsShuffle(table) },
    { state: 0, cycle: 8, seconds: 1 },
  ];
}
export function applyCycle(io: TableIO, rawTable: DragonTigerTable, cycle: number) {
  const table = rawTable;
  if ([0, 1].includes(cycle)) {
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
    table.state = 4;
    if (table.lastResult) return;
    const natural = table.preparedHand || prepareHand(io, table);
    let hand = natural;
    const commitFinalHand = (finalHand: typeof hand) => {
      commitShoeHand(io, table, table.deck, finalHand.next - 2, ["dragon", "tiger"], table.cutIndex);
    };
    const setLastResult = (finalHand: typeof hand) => {
      const result = winningAreas(finalHand.dragon, finalHand.tiger, table.playMode);
      table.lastResult = {
        ...result,
        areaOdds: finalHand.areaOdds,
        showdownPokers: { dragon: [finalHand.dragon], tiger: [finalHand.tiger] },
        showdownTypes: { dragon: result.d, tiger: result.t },
      };
      return result;
    };
    const publishShowdown = (finalHand: typeof hand) => {
      table.deckPos = finalHand.next;
      table.remainCardsNum = table.deck.length - table.deckPos;
      table.dealCardCount += 2;
      table.dealRealCount = table.dealCardCount;
      const scored = table.lastResult ?? setLastResult(finalHand);
      // setLastResult assigns table.lastResult; keep a definite reference for payload.
      const published = table.lastResult!;
      table.shoeHands = (table.shoeHands || 0) + 1;
      table.ways[1] = [
        { result: scored.result, winArea: scored.areas.slice() },
        ...((table.ways[1] || []) as DragonTigerRoadEntry[]),
      ].slice(0, 180);
      io.broadcast(PUSH.SHOWDOWN_POKERS, {
        roomId: table.roomId,
        roomType: table.roomType,
        ...resultPayload(table, published),
        winningAreas: scored.areas,
        realScore: 0,
        areaWinningScores: {},
        remainCardsNum: table.remainCardsNum,
        cutIndex: table.cutIndex,
      });
    };
    const reveal = (finalHand: typeof hand) => {
      commitFinalHand(finalHand);
      setLastResult(finalHand);
      reserveCardBets(io, table, payoutAdapter(table));
      publishShowdown(finalHand);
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
            setLastResult(hand);
            await reserveCardBetsAsync(io, table, payoutAdapter(table));
          },
          forceLose: () => {
            if (skipForceLose) {
              setLastResult(hand);
              return;
            }
            const lose = humanBanker
              ? buildDragonTigerBankerCandidates(table, natural).find((c) => c.id === "lose")
              : buildDragonTigerCandidates(table, natural, io).find((c) => c.id === "lose");
            if (lose) {
              hand = applyDragonTigerDecision(io, table, natural, decisionFromLoseCandidate(lose));
            } else {
              log?.error?.(
                "Dragon-tiger PrePay failed; no lose candidate, keeping natural",
              );
            }
            setLastResult(hand);
          },
          log,
          context: humanBanker && !humanBets
            ? "Dragon-tiger PrePay failed once; forcing banker-lose without retry"
            : "Dragon-tiger PrePay failed once; forcing PLAYER_LOSE without retry",
        });
        // Commit after PrePay/forceLose so the proof matches final cards.
        commitFinalHand(hand);
        setLastResult(hand);
        publishShowdown(hand);
      })();
    }
    reveal(hand);
  } else if (cycle === 6) {
    table.state = 6;
    const result = table.lastResult;
    if (!result) return;
    return (result.settlementTask ||= Promise.resolve(
      settleCardBets(io, table, payoutAdapter(table)),
    ).then(() => {
      const dealt = table.preparedHand;
      if (dealt && result.settled) finishShoeHand(io, table, dealt.next - 2, dealt.next);
    }).finally(() => {
      result.settlementTask = null;
    }));
  } else if (cycle === 7) {
    table.state = 7;
    table.collectCardCount = table.dealCardCount;
  } else if (cycle === 80) {
    table.state = 8;
    Object.assign(table, cutDeck(makeShoe(table.config.decks)));
    table.deckPos = 0;
    table.remainCardsNum = table.deck.length;
    table.collectCardCount = table.dealCardCount = table.dealRealCount = 0;
    table.cardColor ^= 1;
    table.ways = { 1: [], 9: [] };
    table.shoeHands = 0;
    table.shuffleRequested = false;
    io.broadcast(PUSH.SHUFFLING_POKERS, {
      roomId: table.roomId,
      roomType: table.roomType,
      cardColor: table.cardColor,
      cutIndex: table.cutIndex,
      cutCardIndex: table.cutCardIndex,
      card: -1,
      point: 0,
    });
  } else if (cycle === 8) {
    if (table.lastResult && !table.lastResult.settled)
      throw new Error("Cannot discard unsettled dragon-tiger bets");
    table.state = 0;
    table.inning++;
    table.preparedHand = null;
    table.controlNaturalSnapshot = null;
    table.lastResult = null;
    table.totalBetsByArea = emptyAreas(table.config.odds, table.playMode);
    table.playerBets.clear();
    table.baccaratFlying = false;
    owner.beforeRound(io, table);
  } else throw new Error("Unsupported dragon-tiger cycle");
}

function payoutAdapter(table: DragonTigerTable): DragonTigerPayoutAdapter {
  return {
    calculate(table: DragonTigerTable, result: DragonTigerResult, mine: readonly HundredBet[]) {
      const areaWinningScores: Record<number, number> = {},
        betOdds: Record<number, number> = {};
      let realScore = 0,
        stake = 0;
      for (const bet of mine) {
        const price = result.areaOdds[bet.areaId]?.oddsList[0];
        const net = netScore(bet, result, price);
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
    snapshot: multiRoomSnapshot,
    resultPayload,
    record: history.record,
    bankerAreas: table.config.bankerAreas,
  };
}
