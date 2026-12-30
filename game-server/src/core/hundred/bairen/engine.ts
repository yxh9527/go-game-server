import type { RoomState, PlayerSession } from "../../../../../shared/types";
import { beginPublicRound } from "../../../../../shared/public-round";
import type {
  HundredBet,
  HundredHistoryTable,
} from "../types";
import type {
  BairenSession,
  BairenAdapter,
  BairenPhases,
  BairenEngineTable,
  BairenEngineHand,
  BairenEngineIO,
  BairenEngineHost,
  BairenEngineContext,
  BairenEnginePlayerHost,
  BairenEnginePlayerContext,
  BairenBetRequest,
  BairenCancelRequest,
  BairenSettlement,
} from "./types";
import type { AuthorityTable, FinanceSettlementInput } from "../../../wallet/types";
import * as history from "../room-history";
import { credit, debit, walletOf, walletSucceeded, walletRejected } from "../../../wallet/index";
import { scoreAmount, validWager, checkedTotal, beforeWagerDeadline } from "../../wager";
import { openWagerWindow, predatesWagerWindow } from "../wager-window";
import { PUSH } from "../../../messages";
import { hundredWalletContext } from "../../robot/robot";
import { canAddHundredBettor } from "../../../../../shared/cash-limits";
import { wagerFinance, creditFinance, financeRound, usesLottery } from "../finance";
import { commitShoeHand, finishShoeHand } from "../card-shoe/fair-proof";
import {
  applyBairenDecision,
  buildBairenCandidates,
  hasHumanBets as hasBairenHumanBets,
} from "../../control/hundred/bairen-control";
import {
  decisionFromLoseCandidate,
  ensureReservedOrForceLose,
} from "../../control/hundred/prepay-force-lose";

export const PHASE = Object.freeze({
  IDLE: 0,
  DEALING: 1,
  BETTING: 2,
  SHOWDOWN: 4,
  SETTLING: 5,
  STATS: 6,
  ENDED: 7,
});
const defaultPhases = PHASE;
export function createBairenEngine(adapter: BairenAdapter) {
  const PHASE: BairenPhases = adapter.phases || defaultPhases;
  function historyList(table: RoomState, uid: number | undefined) {
    return history.list(table as unknown as HundredHistoryTable, uid);
  }

  function historyDetail(table: RoomState, uid: number | undefined, inning: number) {
    return history.detail(table as unknown as HundredHistoryTable, uid, inning);
  }

  const { areaIds, createHand, visibleCards, resultCards, roadSnapshot, outcome } = adapter;
  const numericOdds = (table: BairenEngineTable) => table.hand?.areaOdds || table.rules.betAreaOdds;
  const emptyTotals = () => Object.fromEntries(areaIds.map((id) => [id, 0]));
  const safeMoney = (value: unknown): value is number =>
    Number.isSafeInteger(value) && (value as number) > 0;

  // Snapshots and multi-bet cards use objects; the main-table 6212 uses numbers.
  function configuredOdds(rawTable: RoomState) {
    const table = rawTable as unknown as BairenEngineTable;
    return Object.fromEntries(areaIds.map((id) => [id, { id, odds: numericOdds(table)[id] }]));
  }

  function betAreaTotals(rawTable: RoomState) {
    const table = rawTable as unknown as BairenEngineTable;
    return Object.fromEntries(areaIds.map((id) => [id, table.totalBetsByArea?.[id] || 0]));
  }

  function roomSnapshot(rawTable: RoomState, session: PlayerSession) {
    const table = rawTable as unknown as BairenEngineTable;
    const awaitingProof = table.fairPersistence?.openingInning === table.inning;
    const hand = awaitingProof ? null : table.hand;
    const myBets = table.playerBets.get(Number(session.userId)) || [];
    const ownBets = Object.fromEntries(myBets.map((row) => [row.areaId, { ...row }]));
    const now = Date.now();
    const visible = hand ? visibleCards(hand, table.rules) : null;
    const personal = adapter.personalResult ? hand?.settlements?.get(Number(session.userId)) : null;
    return {
      roomType: table.roomType,
      roomId: table.roomId,
      playMode: table.rules.playMode,
      state: awaitingProof ? PHASE.IDLE : table.state,
      inning: table.inning,
      playerId: Number(session.userId),
      playerNum: table.people,
      points: session.wallet,
      realScore: 0,
      countDown: awaitingProof ? 0 : Math.max(0, table.phaseEndsAt - now),
      totalBetsByArea: betAreaTotals(table),
      betAreaIds: Object.keys(ownBets).map(Number),
      ownBets,
      hundredParams: {
        gameName: table.rules.gameName,
        gameRoomConfigId: table.rules.gameRoomConfigId,
        maxBet: table.rules.maxBet,
        betAreaOdds: awaitingProof ? {} : configuredOdds(table),
      },
      areaOdds: awaitingProof ? {} : numericOdds(table),
      ways: roadSnapshot(table),
      boardTypeStats: table.boardTypeStats,
      ...adapter.statistics?.(table),
      systemInningScore: table.systemInningScore || 0,
      systemTodayTotalScore: table.systemTodayTotalScore || 0,
      winType: 0,
      waitingNextRound: table.state >= PHASE.SETTLING ? Math.max(0, table.phaseEndsAt - now) : 0,
      consecutiveWinCounts: table.consecutiveWinCounts || {},
      maintenance: false,
      forcedWin: false,
      cardColor: table.cardColor,
      cutCardIndex: hand?.cutCardIndex,
      dealPokers: hand ? visibleCards(hand, table.rules) : adapter.emptyCards(),
      ...(adapter.snapshotCards?.(hand ? visible : adapter.emptyCards()) || {}),
      ...(hand && table.state >= PHASE.DEALING && table.state < PHASE.SHOWDOWN
        ? {
            showdownPokers: adapter.visibleShowdown(visible),
          }
        : {}),
      ...(hand && table.state >= PHASE.SHOWDOWN
        ? {
            showdownPokers: resultCards(hand),
            showdownTypes: adapter.showdownTypes(hand),
            ...outcome(hand),
            ...adapter.resultFields?.(table, hand),
            areaWinningScores: {},
            ...(personal
              ? { areaWinningScores: personal.areaWinningScores, realScore: personal.realScore }
              : {}),
          }
        : {}),
      customData: 2,
    };
  }

  function pushRoomState(
    io: BairenEngineIO,
    table: BairenEngineTable,
    extra: Record<string, unknown> = {},
  ) {
    const payload = {
      roomType: table.roomType,
      roomId: table.roomId,
      inning: table.inning,
      // The original multi-bet model drops updates without its context tag.
      customData: 2,
      state: table.state,
      countDown: Math.max(0, table.phaseEndsAt - Date.now()),
      areaOdds: configuredOdds(table),
      totalBetsByArea: betAreaTotals(table),
      ways: roadSnapshot(table),
      cardColor: table.cardColor,
      ...adapter.statistics?.(table),
      ...extra,
    };
    io.broadcast(PUSH.MB_SNC_ROOM_STATE, payload);
    io.broadcast(PUSH.GAME_STATE, {
      state: table.state,
      inning: table.inning,
      roomType: table.roomType,
      roomId: table.roomId,
      ways: roadSnapshot(table),
      cardColor: table.cardColor,
      ...adapter.statistics?.(table),
      systemInningScore: table.systemInningScore || 0,
      systemTodayTotalScore: table.systemTodayTotalScore || 0,
      countDown: Math.max(0, table.phaseEndsAt - Date.now()),
      consecutiveWinCounts: table.consecutiveWinCounts || {},
    });
  }

  function beginRound(
    io: BairenEngineIO,
    rawTable: RoomState,
    now = Date.now(),
    rng = Math.random,
  ) {
    const table = rawTable as unknown as BairenEngineTable;
    if (adapter.beforeRound?.(table, io, now, rng)) {
      pushRoomState(io, table);
      return;
    }
    table.hand = createHand(table, rng);
    beginPublicRound(table, table.inning);
    table.hand.betReserveFactor = table.config.betBalanceFactor || 1;
    adapter.prepareRound?.(table, table.hand);
    table.hand.createdAt = now;
    // Fair proof commits once after SHOWDOWN control finalizes the hand.
    table.state = adapter.startBetting ? PHASE.BETTING : PHASE.DEALING;
    if (adapter.startBetting) openWagerWindow(table);
    table.phaseEndsAt =
      now +
      (adapter.startBetting ? table.config.betSeconds || 20 : adapter.dealSeconds || 1) * 1000;
    table.totalBetsByArea = emptyTotals();
    table.playerBets.clear();
    table.cardColor = table.inning % 2;
    const hand = table.hand;
    const publishDeal = () => {
      if (table.hand !== hand) return;
      const cards = visibleCards(hand, table.rules);
      io.broadcast(PUSH.DEAL_CARDS_AND_ODDS, {
        ...cards,
        cutCardIndex: hand.cutCardIndex,
        areaOdds: numericOdds(table),
        roomType: table.roomType,
        playMode: table.rules.playMode,
        inning: table.inning,
        cardColor: table.cardColor,
      });
      pushRoomState(io, table, { dealPokers: cards });
    };
    // Also cover snapshot/RPC paths that do not pass through room transport.
    const proof = table.fairPersistence;
    if (proof?.pending.has(table.inning)) proof.messages.push(publishDeal);
    else publishDeal();
  }

  function acceptBet(rawCtx: BairenEnginePlayerHost, request: unknown, responseId = 6201) {
    const ctx = rawCtx as unknown as BairenEnginePlayerContext;
    let body = request as BairenBetRequest;
    body = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const { table, session, io } = ctx;
    const current = table.playerBets.get(Number(session.userId)) || [];
    const result = (code: number) => {
      const payload = {
        points: session.wallet,
        roomType: table.roomType,
        code,
        roomId: table.roomId,
        customData: Number(body?.customData ?? 2),
        myBets: current.map((row) => ({ ...row })),
        myTotalBets: current.map((row) => ({ ...row })),
        betAreaIds: current.map((row) => row.areaId),
      };
      io.sendUser?.(session.userId, responseId, payload);
    };
    if (
      !canAddHundredBettor(table, session.userId) ||
      table.fairPersistence?.pending.size ||
      table.closing ||
      predatesWagerWindow(table, body) ||
      !beforeWagerDeadline(table.phaseEndsAt) ||
      table.hand?.cancelTask ||
      table.hand?.pendingCancel ||
      table.hand?.settling ||
      table.hand?.settled ||
      table.state !== PHASE.BETTING ||
      Number(body.roomType) !== Number(table.roomType) ||
      (body.roomId != null && Number(body.roomId) !== Number(table.roomId))
    ) {
      result(1);
      return false;
    }
    const params = Array.isArray(body.params) ? body.params : [];
    const normalized: HundredBet[] = [];
    for (const row of params as ({ areaId?: unknown; total?: unknown } | null)[]) {
      const areaId = Number(row?.areaId),
        total = scoreAmount(row?.total);
      if (
        !areaIds.includes(areaId) ||
        !safeMoney(total) ||
        total < table.rules.minBet ||
        total > table.rules.maxBet ||
        (table.config.rejectZeroOdds && !(numericOdds(table)[areaId] > 0))
      ) {
        result(1);
        return false;
      }
      normalized.push({ areaId, total });
    }
    const requested = checkedTotal(normalized.map((row) => row.total));
    const byArea = new Map<number, number>(current.map((row) => [row.areaId, row.total]));
    for (const row of normalized) byArea.set(row.areaId, (byArea.get(row.areaId) || 0) + row.total);
    if (
      adapter.validateBet &&
      (Date.now() >= table.phaseEndsAt || !adapter.validateBet(table, byArea))
    ) {
      result(1);
      return false;
    }
    const balanceFactor = table.hand?.betReserveFactor || table.config.betBalanceFactor || 1;
    if (
      !normalized.length ||
      !Number.isSafeInteger(requested) ||
      !validWager(requested * balanceFactor, walletOf(ctx).available(session))
    ) {
      result(1);
      return false;
    }
    if (
      [...byArea.values()].some(
        (total) => !Number.isSafeInteger(total) || total > table.rules.maxBet,
      )
    ) {
      result(1);
      return false;
    }
    const debited = debit(
      session,
      requested * balanceFactor,
      ctx,
      wagerFinance(walletOf(ctx), table, normalized, balanceFactor),
    );
    if (!walletSucceeded(debited)) {
      result(1);
      return false;
    }
    for (const row of normalized) {
      const existing = current.find((item) => item.areaId === row.areaId);
      if (existing) existing.total += row.total;
      else current.push({ ...row });
      table.totalBetsByArea[row.areaId] = (table.totalBetsByArea[row.areaId] || 0) + row.total;
    }
    table.playerBets.set(Number(session.userId), current);
    const own = current.map((row) => ({ ...row }));
    io.broadcast(PUSH.BET_BROADCAST, {
      roomType: table.roomType,
      roomId: table.roomId,
      allPlayerBets: areaIds.map((areaId) => ({ areaId, total: table.totalBetsByArea[areaId] })),
    });
    const payload = {
      points: session.wallet,
      roomType: table.roomType,
      code: 0,
      myBets: own,
      myTotalBets: own,
      betAreaIds: own.map((row) => row.areaId),
      roomId: table.roomId,
      customData: Number(body?.customData ?? 2),
    };
    io.sendUser?.(session.userId, responseId, payload);
    return true;
  }

  async function cancelBets(rawCtx: BairenEnginePlayerHost, request: unknown = {}) {
    const ctx = rawCtx as unknown as BairenEnginePlayerContext;
    const body = request as BairenCancelRequest;
    const { table, session, io } = ctx;
    const uid = Number(session.userId),
      hand = table.hand;
    const respond = (code: number, canceledIds: number[] = []) =>
      io.sendUser?.(uid, 6211, {
        code,
        areaIds: canceledIds,
        roomType: table.roomType,
        roomId: table.roomId,
        points: session.wallet,
        myBets: table.playerBets.get(uid) || [],
        myTotalBets: table.playerBets.get(uid) || [],
        betAreaIds: (table.playerBets.get(uid) || []).map((b) => b.areaId),
      });
    if (
      !hand ||
      hand.cancelTask ||
      hand.settling ||
      table.state !== PHASE.BETTING ||
      (!hand.pendingCancel && Date.now() >= table.phaseEndsAt) ||
      Number(body.roomType) !== Number(table.roomType) ||
      (body.roomId != null && Number(body.roomId) !== Number(table.roomId)) ||
      !Array.isArray(body.areaIds) ||
      body.areaIds.some((id: unknown) => !areaIds.includes(Number(id)))
    ) {
      respond(100085);
      return true;
    }
    const ids = new Set<number>(body.areaIds.map(Number)),
      current = table.playerBets.get(uid) || [];
    const canceled = current.filter((b) => ids.has(b.areaId));
    if (usesLottery(walletOf(ctx), table) && canceled.length !== current.length) {
      respond(100085);
      return true;
    }
    const refund = canceled.reduce((sum, bet) => sum + bet.total * (hand.betReserveFactor || 1), 0);
    if (!refund) {
      respond(0);
      return true;
    }
    const pending = hand.pendingCancel;
    if (pending && (pending.uid !== uid || JSON.stringify([...ids].sort()) !== pending.areas)) {
      respond(100085);
      return true;
    }
    const operation = (hand.pendingCancel ||= {
      uid,
      areas: JSON.stringify([...ids].sort()),
      serial: (hand.cancelSerial = (hand.cancelSerial || 0) + 1),
      session,
      request: { roomType: table.roomType, roomId: table.roomId, areaIds: [...ids] },
    });
    // Block phase advancement until wallet and aggregate bets agree.
    const task = Promise.resolve()
      .then(async () => {
        const result = await credit(session, refund, hundredWalletContext(ctx, session), {
          operation,
          key:
            "hundred-cancel:" +
            table.agentId +
            ":" +
            table.roomId +
            ":" +
            table.inning +
            ":" +
            uid +
            ":" +
            operation.serial,
          ...creditFinance(walletOf(ctx), table, "cancel"),
        });
        if (walletRejected(result)) {
          delete hand.pendingCancel;
          respond(100085);
          return;
        }
        table.playerBets.set(
          uid,
          current.filter((b) => !ids.has(b.areaId)),
        );
        for (const bet of canceled) table.totalBetsByArea[bet.areaId] -= bet.total;
        delete hand.pendingCancel;
        respond(
          0,
          canceled.map((b) => b.areaId),
        );
        io.broadcast(PUSH.BET_BROADCAST, {
          roomType: table.roomType,
          roomId: table.roomId,
          allPlayerBets: areaIds.map((areaId) => ({
            areaId,
            total: table.totalBetsByArea[areaId],
          })),
        });
      })
      .finally(() => {
        hand.cancelTask = null;
      });
    hand.cancelTask = task;
    await task;
    return true;
  }

  function resultForBets(table: BairenEngineTable, bets: readonly HundredBet[]) {
    const scores: Record<number, number> = {};
    let net = 0;
    const hand = table.hand!,
      odds = numericOdds(table);
    for (const bet of bets || []) {
      scores[bet.areaId] = adapter.betNet(hand, bet, odds);
      net += scores[bet.areaId];
    }
    return { net, scores };
  }

  async function settleRound(rawCtx: BairenEngineHost) {
    const ctx = rawCtx as unknown as BairenEngineContext;
    const { table, io } = ctx;
    if (
      !table.hand ||
      table.hand.cancelTask ||
      table.hand.pendingCancel ||
      table.hand.settled ||
      table.hand.settling
    )
      return false;
    const hand = table.hand;
    hand.settling = true;
    try {
      hand.tieAreas = outcome(hand).tieAreas;
      const rankTypes = adapter.showdownTypes(hand);
      const cards = resultCards(hand);
      const extraResult = adapter.resultFields?.(table, hand) || {};
      const lostAreas = outcome(hand).lostAreas;
      if (!hand.roadsUpdated) {
        adapter.updateRoads(table, hand);
        hand.roadsUpdated = true;
      }
      const ways = roadSnapshot(table);
      const settlements = (hand.settlements ||= new Map<number, BairenSettlement>());
      const financeResults: FinanceSettlementInput[] = [];
      table.systemInningScore = 0;
      for (const [uid, bets] of table.playerBets) {
        const session = table.playerSessions.get(uid) || io.sessionFor?.(uid);
        if (!session) continue;
        const { net, scores } = resultForBets(table, bets);
        table.systemInningScore -= net;
        const reserved = bets.reduce(
          (sum, bet) => sum + bet.total * (hand.betReserveFactor || 1),
          0,
        );
        const payout = reserved + net;
        if (usesLottery(walletOf(ctx), table) && !session.bot)
          financeResults.push({
            session,
            payout,
            record: { roomId: table.roomId, inning: table.inning, bets, scores, net },
          });
        if (!Number.isSafeInteger(payout) || payout < 0)
          throw new Error("Invalid hundred settlement payout for user " + uid);
        if (!settlements.has(Number(uid))) {
          if (payout > 0) {
            const paid = await credit(session, payout, hundredWalletContext(ctx, session), {
              operation: hand,
              key:
                "bairen:" +
                table.agentId +
                ":" +
                table.roomType +
                ":" +
                table.roomId +
                ":" +
                table.inning +
                ":" +
                uid,
              ...creditFinance(walletOf(ctx), table, "payout"),
            });
            if (walletRejected(paid))
              throw new Error("Hundred settlement credit rejected for user " + uid);
          }
          settlements.set(Number(uid), {
            areaWinningScores: scores,
            realScore: net,
            points: session.wallet,
          });
        }
        io.sendUser?.(uid, PUSH.PLAYER_BALANCE_UPDATE, { points: session.wallet });
      }
      table.hundredSettledInning = table.inning;
      if (usesLottery(walletOf(ctx), table))
        walletOf(ctx).settleLottery!(
          table as unknown as AuthorityTable,
          financeRound(table),
          financeResults,
          {
            inning: table.inning,
            cards,
            rankTypes,
            lostAreas,
            extraResult,
            winningAreas: hand.winningAreas,
            tieAreas: hand.tieAreas,
          },
        );
      hand.settled = true;
      table.recordUserCenter?.(
        [...settlements].map(([uid, r]) => ({
          uid,
          score: r.realScore,
          xiaZhuData: (table.playerBets.get(uid) || []).reduce((sum, b) => sum + b.total, 0),
        })),
        {
          inning: table.inning,
          publicResult: {
            showdownPokers: cards,
            showdownTypes: rankTypes,
            ...outcome(hand),
            ...extraResult,
          },
          details: Object.fromEntries(
            [...settlements].map(([uid, r]) => [
              uid,
              {
                areaWinningScores: r.areaWinningScores,
                betDetailTableMap: Object.fromEntries(
                  (table.playerBets.get(uid) || []).map((b) => [
                    b.areaId,
                    {
                      areaId: b.areaId,
                      betScore: b.total,
                      realScore: r.areaWinningScores[b.areaId],
                      score: b.total * (hand.betReserveFactor || 1) + r.areaWinningScores[b.areaId],
                      tax: 0,
                      odds: (hand.areaOdds || table.rules.betAreaOdds)[b.areaId],
                    },
                  ]),
                ),
              },
            ]),
          ),
        },
      );
      const viewers = new Map<number, BairenSession>();
      io.forEachPlayer?.((session: BairenSession) => viewers.set(Number(session.userId), session));
      for (const [uid, session] of table.playerSessions) viewers.set(Number(uid), session);
      if (hand.fairDeal || adapter.finishFairHand) {
        const proofViewers: number[] = [];
        for (const [uid, session] of viewers) {
          if (!session.bot && Number.isSafeInteger(uid) && uid > 0) proofViewers.push(uid);
        }
        if (hand.fairDeal) {
          const { start, actions } = hand.fairDeal;
          finishShoeHand(io, table, start, start + actions.length, proofViewers);
        } else {
          adapter.finishFairHand?.(io, table, proofViewers);
        }
      }
      // An observer can leave between the commitment and settlement. Keep
      // their historical authorization without sending them a settlement.
      const replayViewers = new Map<number, unknown>(viewers);
      for (const uid of table.fairCodes?.get(table.inning)?.viewers || []) {
        if (!replayViewers.has(uid)) replayViewers.set(uid, {});
      }
      history.record(
        table,
        {
          showdownPokers: cards,
          showdownTypes: rankTypes,
          winAreaIds: hand.winningAreas.slice(),
          tieAreaIds: hand.tieAreas.slice(),
          lostAreaIds: lostAreas,
          ...extraResult,
        },
        replayViewers,
        settlements,
      );
      for (const [uid, session] of viewers) {
        const result = settlements.get(uid) || {
          areaWinningScores: {},
          realScore: 0,
          points: session.wallet,
        };
        if (adapter.personalResult)
          io.sendUser?.(uid, PUSH.SHOWDOWN_POKERS, {
            roomType: table.roomType,
            roomId: table.roomId,
            inning: table.inning,
            showdownPokers: cards,
            showdownTypes: rankTypes,
            ...outcome(hand),
            ...extraResult,
            ...result,
            ways,
            ...adapter.statistics?.(table),
            winType: 0,
          });
        io.sendUser?.(uid, PUSH.MB_ROOM_BET_SETTLE, {
          roomType: table.roomType,
          roomId: table.roomId,
          inning: table.inning,
          showdownPokers: cards,
          showdownTypes: rankTypes,
          winningAreas: hand.winningAreas,
          tieAreas: hand.tieAreas,
          lostAreas,
          ...extraResult,
          ...result,
          ways,
          ...adapter.statistics?.(table),
          winType: 0,
          boardTypeStats: table.boardTypeStats,
          customData: 2,
        });
      }
      table.systemTodayTotalScore = (table.systemTodayTotalScore || 0) + table.systemInningScore;
      for (const uid of table.playerSessions.keys()) {
        if (!table.visitors.has(uid)) table.playerSessions.delete(uid);
      }
      table.lastResult = {
        inning: table.inning,
        winningAreas: hand.winningAreas.slice(),
        winner: hand.winner,
      };
      table.state = PHASE.SETTLING;
      table.phaseEndsAt = Date.now() + (table.config.settleSeconds ?? 3) * 1000;
      pushRoomState(io, table, {
        showdownPokers: cards,
        showdownTypes: rankTypes,
        winningAreas: hand.winningAreas,
      });
      return true;
    } finally {
      hand.settling = false;
    }
  }

  function buildRevealReserve(ctx: BairenEngineContext) {
    const { table, io } = ctx;
    const hand = table.hand!;
    hand.tieAreas = outcome(hand).tieAreas;
    const results: FinanceSettlementInput[] = [];
    for (const [uid, bets] of table.playerBets) {
      const session = table.playerSessions.get(uid) || io.sessionFor?.(uid);
      if (!session || session.bot || !bets.length) continue;
      const { net, scores } = resultForBets(table, bets);
      const payout =
        bets.reduce((sum, bet) => sum + bet.total * (hand.betReserveFactor || 1), 0) + net;
      results.push({
        session,
        payout,
        record: { roomId: table.roomId, inning: table.inning, bets, scores, net },
      });
    }
    return {
      hand,
      results,
      outcome: {
        inning: table.inning,
        cards: resultCards(hand),
        rankTypes: adapter.showdownTypes(hand),
        lostAreas: outcome(hand).lostAreas,
        extraResult: adapter.resultFields?.(table, hand) || {},
        winningAreas: hand.winningAreas,
        tieAreas: hand.tieAreas,
      },
    };
  }

  function reserveBeforeReveal(ctx: BairenEngineContext) {
    const wallet = walletOf(ctx);
    if (!usesLottery(wallet, ctx.table)) return;
    const prepared = buildRevealReserve(ctx);
    wallet.reserveLottery!(
      ctx.table as unknown as AuthorityTable,
      financeRound(ctx.table),
      prepared.results,
      prepared.outcome,
    );
  }

  async function reserveBeforeRevealAsync(ctx: BairenEngineContext): Promise<void> {
    const wallet = walletOf(ctx);
    if (!usesLottery(wallet, ctx.table)) return;
    const prepared = buildRevealReserve(ctx);
    const authorityTable = ctx.table as unknown as AuthorityTable;
    const round = financeRound(ctx.table);
    if (wallet.awaitReserveLottery) {
      await wallet.awaitReserveLottery(authorityTable, round, prepared.results, prepared.outcome);
      return;
    }
    await Promise.resolve(
      wallet.reserveLottery!(authorityTable, round, prepared.results, prepared.outcome),
    );
  }

  function tick(
    io: BairenEngineIO,
    rawTable: RoomState,
    now = Date.now(),
    ctx: Omit<BairenEngineHost, "table" | "io"> = {},
  ) {
    const table = rawTable as unknown as BairenEngineTable;
    if (table.fairPersistence?.pending.size) return;
    if (table.hand?.cancelTask) return;
    if (table.hand?.controlTask) return;
    const pendingCancel = table.hand?.pendingCancel;
    if (pendingCancel) {
      return cancelBets(
        { ...ctx, io, table, session: pendingCancel.session },
        pendingCancel.request,
      );
    }
    if (PHASE.SHUFFLING != null && table.state === PHASE.SHUFFLING) {
      if (now < table.phaseEndsAt) return;
      table.state = PHASE.IDLE;
    }
    if (!table.hand) {
      beginRound(io, table, now);
      return;
    }
    if (now < table.phaseEndsAt) return;
    if (table.state === PHASE.DEALING) {
      table.state = PHASE.BETTING;
      openWagerWindow(table);
      // Incremental BETTING starts the original card's fixed 20-second clock.
      table.phaseEndsAt =
        now + (ctx.gameConfig?.betSeconds || table.config.betSeconds || 20) * 1000;
      pushRoomState(io, table, { dealPokers: visibleCards(table.hand, table.rules) });
      return;
    }
    if (table.state === PHASE.BETTING) {
      if (PHASE.STOP_BETTING != null) {
        table.state = PHASE.STOP_BETTING;
        table.phaseEndsAt = now + (adapter.stopSeconds || 1) * 1000;
        pushRoomState(io, table);
        return;
      }
    }
    if (
      table.state === PHASE.BETTING ||
      (PHASE.STOP_BETTING != null && table.state === PHASE.STOP_BETTING)
    ) {
      table.state = PHASE.SHOWDOWN;
      const commitFinalFairHand = (hand: BairenEngineHand) => {
        const deal = hand.fairDeal;
        if (deal) {
          commitShoeHand(io, table, deal.cards, deal.start, deal.actions, deal.cutPos);
        } else {
          adapter.commitFairHand?.(io, table, hand);
        }
      };
      const publishReveal = () => {
        const hand = table.hand;
        if (!hand) return;
        table.phaseEndsAt =
          now + (adapter.revealSeconds?.(table) || table.config.revealSeconds || 3) * 1000;
        const cards = resultCards(hand);
        io.broadcast(PUSH.SHOWDOWN_POKERS, {
          roomType: table.roomType,
          roomId: table.roomId,
          inning: table.inning,
          showdownPokers: cards,
          showdownTypes: adapter.showdownTypes(hand),
          ...outcome(hand),
          ...adapter.resultFields?.(table, hand),
          ways: roadSnapshot(table),
          ...adapter.statistics?.(table),
          winType: 0,
          points: -1,
          realScore: 0,
        });
        // The panel reads its open-card model immediately on GAME_STATE=4.
        pushRoomState(io, table, {
          showdownPokers: cards,
          showdownTypes: adapter.showdownTypes(hand),
        });
      };
      const reveal = () => {
        if (table.hand) commitFinalFairHand(table.hand);
        reserveBeforeReveal({ ...ctx, table, io });
        publishReveal();
      };
      const natural = table.hand!;
      const wallet = walletOf({ ...ctx, table, io });
      if (usesLottery(wallet, table) && hasBairenHumanBets(table, io)) {
        // Product: PrePay current/natural hand first; resample only on failure; then commit.
        const task = (async () => {
          const log =
            ctx.runtime?.log ||
            (io as { log?: { error?(...args: unknown[]): void } }).log;
          try {
            await ensureReservedOrForceLose({
              tryReserve: () => reserveBeforeRevealAsync({ ...ctx, table, io }),
              forceLose: () => {
                if (!adapter.resampleHand || !table.hand) return;
                const lose = buildBairenCandidates(table, natural, adapter, io).find(
                  (c) => c.id === "lose",
                );
                if (lose)
                  applyBairenDecision(
                    io,
                    table,
                    adapter,
                    natural,
                    decisionFromLoseCandidate(lose),
                  );
              },
              mark: table as { prepayForceLose?: boolean },
              log,
              context: "Bairen PrePay failed once; forcing PLAYER_LOSE without retry",
            });
          } finally {
            if (table.hand) table.hand.controlTask = null;
          }
          // Commit after PrePay/forceLose so the proof matches final cards.
          if (table.hand) commitFinalFairHand(table.hand);
          publishReveal();
        })();
        natural.controlTask = task;
        return task;
      }
      reveal();
      return;
    }
    if (table.state === PHASE.SHOWDOWN) {
      if (PHASE.COMPARING != null) {
        table.state = PHASE.COMPARING;
        table.phaseEndsAt = now + (adapter.compareSeconds || 5) * 1000;
        pushRoomState(io, table);
        return;
      }
    }
    if (
      table.state === PHASE.SHOWDOWN ||
      (PHASE.COMPARING != null && table.state === PHASE.COMPARING)
    ) {
      const promise = settleRound({ ...ctx, table, io });
      promise?.catch?.((error: unknown) =>
        ctx.runtime?.log?.error(
          "hundred settlement failed",
          (error as { message?: unknown }).message,
        ),
      );
      return promise;
    }
    if (table.state === PHASE.SETTLING) {
      table.state = PHASE.STATS ?? PHASE.ENDED;
      table.phaseEndsAt =
        PHASE.STATS == null ? now : now + (table.config.nextRoundSeconds || 5) * 1000;
      pushRoomState(io, table);
      return;
    }
    if (table.state === PHASE.STATS) {
      table.state = PHASE.ENDED;
      table.phaseEndsAt = now;
      pushRoomState(io, table);
      return;
    }
    if (table.state === PHASE.ENDED) {
      table.inning += 1;
      table.hand = null;
      table.state = PHASE.IDLE;
      table.phaseEndsAt = now;
      table.totalBetsByArea = emptyTotals();
      table.playerBets.clear();
      if (adapter.phases) pushRoomState(io, table);
    }
  }

  return {
    PHASE,
    historyList,
    historyDetail,
    configuredOdds,
    roadSnapshot,
    createHand,
    visibleCards,
    resultCards,
    betAreaTotals,
    roomSnapshot,
    beginRound,
    acceptBet,
    cancelBets,
    settleRound,
    tick,
  };
}
