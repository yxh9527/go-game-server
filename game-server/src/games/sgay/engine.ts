import type {
  SgayTable,
  SgayPlayer,
  SgaySession,
  SgayIO,
  SgayShowRequest,
  SgayHistoryRequest,
  SgayHistoryPayload,
  SgayHistoryDetail,
} from "./types";
import type { GameSend } from "../../core/game-types";
import { makeDeck, shuffleAndCut } from "../../core/cards/deck";
import { PUSH } from "../../messages";
import * as history from "./room-history";
import { validWager, beforeWagerDeadline } from "../../core/wager";
import { PUSH as MSG } from "./messages";
import { evaluate, cardTypeInfo } from "./hand";
import { payouts } from "./scoring";
import * as robot from "./robot";
import * as features from "../../core/room/features";
import * as fair from "../../core/fair/fair-code";
import { publicSeat, userInfoOf } from "../../core/room/member";
import { walletOf } from "../../wallet/index";
import { usesLottery } from "../../core/hundred/finance";
import {
  dealSgayInitialHoles,
  ensureSgayDealControllable,
  ensureSgayReservedOrForceLose,
  hasLiveHuman,
  humanNetScore,
} from "../../core/control/seat/sgay-control";
const rules = (table: SgayTable) => table.hand?.rules || table.roomRules;
const players = (table: SgayTable) => table.hand?.players || [];
const owner = (table: SgayTable, uid: number | undefined) =>
  players(table).find((p) => p.uid === Number(uid));
export const gameState = (table: SgayTable): string =>
  table.hand
    ? { deal: "DEAL_PERFLOP", bet: "XIAN_RAISE", show: "FLOP" }[table.hand.stage] || "NONE"
    : "NONE";

export function visibleCards(table: SgayTable, p: SgayPlayer, uid: number | undefined): number[] {
  if (p.shown) return p.hole.slice();
  if (p.uid !== Number(uid)) return [-1, -1, -1];
  return table.hand!.stage === "show" ? p.hole.slice() : [...p.hole.slice(0, 2), -1];
}
export const maxMultiple = (table: SgayTable, p: SgayPlayer): number =>
  Math.max(0, Math.min(10, Math.floor(p.member.point / rules(table).ante)));
function operation(table: SgayTable, uid: number | undefined, now = Date.now()) {
  const p = owner(table, uid),
    h = table.hand;
  if (!p || !h || h.stage !== "bet" || p.bet !== null || p.member.pendingDeparture) return [];
  return [
    {
      operation: 1,
      data: {
        isEnable: true,
        ante: rules(table).ante,
        score: rules(table).ante,
        maxMultiple: maxMultiple(table, p),
        leftTime: Math.max(0, Math.ceil((h.deadline - now) / 1000)),
      },
    },
  ];
}
function dealPayload(table: SgayTable, uid: number | undefined) {
  return players(table).map((p) => {
    const cards = visibleCards(table, p, uid),
      visible = cards.every((c) => c >= 0);
    return {
      uid: p.uid,
      pos: p.pos,
      cardList: cards,
      ...(visible ? { cardTypeInfo: cardTypeInfo(cards), cardTypeId: p.result.cardTypeId } : {}),
    };
  });
}
export function snapshot(table: SgayTable, session: SgaySession) {
  const h = table.hand;
  return {
    gameState: gameState(table),
    gameStateStartTime: h?.stageStartedAt || 0,
    currentInning: table.currentInning,
    uidList: players(table).map((p) => p.uid),
    pot: h?.pot || 0,
    roundBetMap: Object.fromEntries(players(table).map((p) => [p.uid, p.bet || 0])),
    currentOperatorId: 0,
    leftTime: h ? Math.max(0, Math.ceil((h.deadline - Date.now()) / 1000)) : 0,
    finalBetPlayerId: 0,
    finalBetPlayerPoint: 0,
    buyDelayCount: 0,
    memberDeskInfos: players(table).map((p) => {
      const cards = visibleCards(table, p, session.userId),
        visible = cards.every((c) => c >= 0);
      return {
        ...publicSeat(p.member),
        state: 3,
        xiaZhuData: p.bet || 0,
        banker: false,
        handPais: cards,
        showCards: p.shown ? p.hole.slice() : [-1, -1, -1],
        isLooked: p.uid === Number(session.userId),
        isShow: p.shown,
        lastOperation: p.bet === null ? 0 : 1,
        ...(visible
          ? {
              cardTypeId: p.result.cardTypeId,
              cardTypeInfo: cardTypeInfo(cards),
              tipsCardTypeInfo: { uid: p.uid, cardTypeInfo: cardTypeInfo(cards) },
            }
          : {}),
      };
    }),
  };
}
export function pushSnapshot(send: GameSend, table: SgayTable, session: SgaySession): void {
  const h = table.hand;
  if (!h) return;
  h.viewers.add(Number(session.userId));
  fair.watchFairHand(table, session.userId);
  send(3260, snapshot(table, session));
  send(MSG.OPERATION, operation(table, session.userId));
}
export function begin(
  io: SgayIO,
  table: SgayTable,
  now = Date.now(),
  deckOverride?: number[],
): boolean {
  if (table.hand) return false;
  const members = table.members.filter(
    (m) => m.point >= table.ante && !m.carryDeadline && !m.pendingDeparture,
  );
  if (members.length < 2) {
    table.phase = "idle";
    return false;
  }
  const { deck, cutCardIndex } = deckOverride
    ? { deck: deckOverride, cutCardIndex: 0 }
    : shuffleAndCut(makeDeck());
  if (
    deck.length < members.length * 3 ||
    new Set(deck).size !== deck.length ||
    deck.some((c) => !Number.isInteger(c) || c < 0 || c > 51)
  )
    throw new Error("Invalid Sgay deck");
  table.currentInning++;
  table.phase = "playing";
  table.hand = {
    rules: structuredClone(table.roomRules),
    behaviorVersion: 1,
    stage: "deal",
    stageStartedAt: now,
    deck,
    cutCardIndex,
    pot: 0,
    deadline: now + table.roomRules.dealTimeMs,
    players: [],
    events: [],
    viewers: new Set([...(table.observers || []), ...members].map((m) => Number(m.uid))),
  };
  table.hand.players = members.map((member) => {
    member.state = 3;
    member.totalBet = 0;
    member.lastOperation = 0;
    return {
      uid: member.uid,
      pos: member.pos,
      name: member.name,
      icon: member.icon,
      bot: member.bot,
      member,
      openingPoint: member.point,
      hole: [] as number[],
      result: undefined as unknown as ReturnType<typeof evaluate>,
      bet: null,
      shown: false,
      actionAt: 0,
      showAt: 0,
    };
  });
  dealSgayInitialHoles(table, deck);
  ensureSgayDealControllable(io, table);
  features.beginHandStats(table, table.hand.players);
  // Local fair for fairCodeDetail, persist at settle.
  fair.beginFairHand(io, table, table.hand.players, 3, undefined, { persist: false });
  io.forEachPlayer?.((session: SgaySession) => {
    if ((session.sgayHydrateUntil ?? 0) > now) io.send!(session.ws, 3260, snapshot(table, session));
    else
      io.send!(session.ws, 3261, {
        currentInning: table.currentInning,
        uidList: members.map((p) => p.uid),
        playMode: 0,
        roomStart: true,
        shuffleTime: 0,
        shuffleEndTime: 0,
        startTime: now,
      });
  });
  if (cutCardIndex) io.broadcast(PUSH.QIPAI_RESULT, cutCardIndex);
  io.broadcast(3263, "DEAL_PERFLOP");
  io.forEachPlayer?.((session: SgaySession) =>
    io.send!(session.ws, MSG.DEAL, dealPayload(table, session.userId)),
  );
  return true;
}
function openBetting(io: SgayIO, table: SgayTable, now: number): void {
  const h = table.hand!;
  h.stage = "bet";
  h.stageStartedAt = now;
  h.deadline = now + rules(table).betTimeMs;
  for (const p of h.players) p.actionAt = now + robot.thinkTime("bet");
  io.broadcast(3263, "XIAN_RAISE");
  io.forEachPlayer?.((session: SgaySession) =>
    io.send!(session.ws, MSG.OPERATION, operation(table, session.userId, now)),
  );
}
export function bet(
  io: SgayIO,
  table: SgayTable,
  uid: number | undefined,
  multiple: unknown,
  now = Date.now(),
  automatic = false,
): boolean {
  const p = owner(table, uid),
    h = table.hand;
  if (
    !p ||
    !h ||
    table.phase !== "playing" ||
    table.closing ||
    (!automatic && p.member.pendingDeparture) ||
    h.stage !== "bet" ||
    h.settled ||
    p.bet !== null ||
    !beforeWagerDeadline(h.deadline, now) ||
    typeof multiple !== "number" ||
    !Number.isInteger(multiple) ||
    multiple < 1 ||
    multiple > maxMultiple(table, p)
  )
    return false;
  const score = rules(table).ante * multiple;
  if (!validWager(score, p.member.point) || !Number.isSafeInteger(h.pot + score)) return false;
  p.manualBet = !automatic;
  p.aboveMinimumBet = !automatic && multiple > 1;
  p.bet = score;
  p.member.point -= score;
  p.member.totalBet = score;
  p.member.lastOperation = 1;
  h.pot += score;
  h.events.push({
    uid: p.uid,
    operationType: 1,
    operationData: multiple,
    bet: score,
    gameState: 4,
    time: now,
  });
  io.broadcast(MSG.BET, {
    uid: p.uid,
    currentBetScore: score,
    totalBetScore: score,
    totalBetScoreMen: 0,
    totalBetScoreNotMen: 0,
    operation: 1,
    point: p.member.point,
    pot: h.pot,
  });
  return true;
}
function reveal(io: SgayIO, table: SgayTable, now: number): void {
  const h = table.hand!;
  h.stage = "show";
  h.stageStartedAt = now;
  h.deadline = now + rules(table).revealTimeMs;
  h.earliest = now + 2500;
  for (const p of h.players) p.showAt = now + robot.thinkTime("show");
  io.broadcast(3263, "FLOP");
  // Only the owner receives the third card for the original rubbing-card UI.
  // Everyone else continues to see masks until 4407 publishes the hand.
  io.forEachPlayer?.((session: SgaySession) =>
    io.send!(session.ws, MSG.DEAL, dealPayload(table, session.userId)),
  );
}
export function show(
  io: SgayIO,
  table: SgayTable,
  uid: number | undefined,
  body: SgayShowRequest = {},
  now = Date.now(),
): boolean {
  const p = owner(table, uid),
    h = table.hand;
  if (
    !p ||
    !h ||
    h.stage !== "show" ||
    p.shown ||
    body.isShow === false ||
    (body.card !== undefined && body.card !== p.hole[2])
  )
    return false;
  p.shown = true;
  h.events.push({ uid: p.uid, operationType: 5, gameState: 11, time: now });
  io.broadcast(MSG.SHOW, {
    uid: p.uid,
    pos: p.pos,
    isShow: true,
    cardTypeInfo: cardTypeInfo(p.hole),
    holeCardList: p.hole.slice(),
  });
  return true;
}
type FundedPlayer = SgayPlayer & { bet: number };
function allPlayersFunded(players: SgayPlayer[]): players is FundedPlayer[] {
  return players.every((player) => player.bet !== null);
}
/** Sync live holes into deck, then replace local fair with the final commitment. */
function commitFinalFairHand(io: SgayIO, table: SgayTable): void {
  const h = table.hand;
  if (!h) return;
  for (let i = 0; i < h.players.length; i += 1) {
    const hole = h.players[i]!.hole;
    for (let j = 0; j < hole.length; j += 1) h.deck[i * 3 + j] = hole[j]!;
  }
  fair.beginFairHand(io, table, h.players, 3, undefined, { replace: true });
}

function finishSettle(io: SgayIO, table: SgayTable, now = Date.now()): boolean {
  const h = table.hand;
  if (!h || h.settled || h.stage !== "show" || !allPlayersFunded(h.players)) return false;
  for (const p of h.players) if (!p.shown) show(io, table, p.uid, {}, now);
  // Sequence: cards final → commit fair → settle/broadcast (PrePay already done).
  commitFinalFairHand(io, table);
  // Carry-in remains available during a hand. Preserve those real chips,
  // and exclude the deposit from winnings/tax instead of restoring an old stack.
  const r = rules(table),
    balances = h.players.map((p) => ({ ...p, openingPoint: p.member.point + p.bet }));
  const paid = new Map(payouts(balances, r.ante, r.taxPercent, r.maxTax).map((p) => [p.uid, p]));
  const results = h.players.map((p) => {
    const payout = paid.get(p.uid)!,
      profile = userInfoOf(p.member);
    // A triple bonus can debit chips beyond the already committed wager.
    // Record that actual extra debit in the same settlement stake total.
    const extraDebit = Math.max(0, -(payout.gross + payout.bonus - payout.tax));
    p.member.point = payout.point;
    p.member.state = 2;
    p.member.totalBet = 0;
    return {
      uid: p.uid,
      pos: p.pos,
      banker: false,
      name: profile.name,
      icon: profile.icon,
      xiaZhuData: p.bet + extraDebit,
      cardTypeId: p.result.cardTypeId,
      secondCardTypeId: 0,
      cardTypeInfo: cardTypeInfo(p.hole),
      showCards: p.hole.slice(),
      handPais: p.hole.slice(),
      playerStatus: 0,
      insuranceBet: 0,
      insuranceProfit: 0,
      winInsurance: 0,
      raiseMultiple: p.bet / r.ante,
      multipleAnte: p.bet,
      score: payout.score,
      point: payout.point,
      totalScore: payout.score,
      finallyScore: payout.score,
      isWin: payout.score > 0,
      take: 0,
      tax: payout.tax,
      bonus: payout.bonus,
    };
  });
  h.settled = true;
  table.taxCollected = (table.taxCollected || 0) + results.reduce((n, p) => n + p.tax, 0);
  io.broadcast(3263, "SETTLE");
  io.broadcast(MSG.SETTLE, results);
  features.finishHandStats(table, results);
  fair.finishFairHand(table, results);
  history.record(table, h, results);
  table.hand = null;
  table.phase = "starting";
  table.startAt = now + r.settleTimeMs;
  features.pushRanking({ table, io });
  return true;
}
function sgayLotteryMayFinish(table: SgayTable): boolean {
  const hand = table.hand;
  if (!hand) return false;
  if (humanNetScore(table) <= 0) return true;
  return hand.seatReserveOutcome != null;
}

export function settle(
  io: SgayIO,
  table: SgayTable,
  now = Date.now(),
): boolean | Promise<void> {
  const h = table.hand;
  if (!h || h.settled || h.stage !== "show" || !allPlayersFunded(h.players)) return false;
  if (h.controlTask) return h.controlTask;

  const wallet = walletOf(io);
  if (usesLottery(wallet, table as never) && hasLiveHuman(table)) {
    // Product sequence: PrePay natural → on fail upgrade unshown bots → commit fair → broadcast.
    const task = (async () => {
      try {
        await ensureSgayReservedOrForceLose(io, table);
      } catch (error) {
        io.log?.error?.("Sgay seat PrePay path failed; holding hand without settle", error);
        if (table.hand) table.hand.controlTask = null;
        throw error;
      }
      try {
        if (!table.hand || table.hand.settled) return;
        if (!sgayLotteryMayFinish(table)) {
          io.log?.error?.(
            "Sgay PrePay refused and forceLose failed; keeping hand (no duplicate PrePay, no next hand)",
            table.roomId,
            table.currentInning,
          );
          throw Object.assign(new Error("INSUFFICIENT_POOL"), {
            code: "INSUFFICIENT_POOL",
            reason: "INSUFFICIENT_POOL",
          });
        }
        finishSettle(io, table, now);
      } finally {
        if (table.hand) table.hand.controlTask = null;
      }
    })();
    h.controlTask = task;
    return task;
  }
  return finishSettle(io, table, now);
}
export function tick(io: SgayIO, table: SgayTable, now: number): void | Promise<void> {
  const h = table.hand;
  if (!h) return;
  if (h.controlTask) return h.controlTask;
  if (h.stage === "deal") {
    if (now >= h.deadline) openBetting(io, table, now);
    return;
  }
  if (h.stage === "bet") {
    for (const p of h.players) {
      if (p.bet !== null) continue;
      if (now >= h.deadline) {
        // Expiry has a single default action through the same validated path.
        bet(io, table, p.uid, 1, h.deadline - 1, true);
      } else if (
        (p.bot || p.member.pendingDeparture || p.member.tuoGuanState) &&
        now >= p.actionAt
      ) {
        bet(
          io,
          table,
          p.uid,
          robot.chooseMultiple({
            cards: p.hole.slice(0, 2),
            maxMultiple: maxMultiple(table, p),
            point: p.member.point,
            ante: rules(table).ante,
            context: p.bot ? robot.decisionContext(table, p) : null,
          }),
          now,
          true,
        );
      }
    }
    if (h.players.every((p) => p.bet !== null)) reveal(io, table, now);
  } else if (h.stage === "show") {
    // PrePay may upgrade unshown bots; defer their public show until finishSettle.
    const deferBotShow =
      usesLottery(walletOf(io), table as never) && hasLiveHuman(table);
    for (const p of h.players) {
      if (p.shown) continue;
      if (deferBotShow && p.bot) continue;
      if (
        now >= h.deadline ||
        ((p.bot || p.member.pendingDeparture || p.member.tuoGuanState) && now >= p.showAt)
      )
        show(io, table, p.uid, {}, now);
    }
    if (h.earliest === undefined || now < h.earliest) return;
    const ready = deferBotShow
      ? h.players.every((p) => p.bot || p.shown) || now >= h.deadline
      : h.players.every((p) => p.shown);
    if (ready) {
      const settled = settle(io, table, now);
      if (settled && typeof settled === "object") return settled;
    }
  }
}
export function historyPayload(
  table: SgayTable,
  body: SgayHistoryRequest,
  uid: number | undefined,
): SgayHistoryPayload {
  return history.query(table, body, uid);
}
export const historyDetail = (
  table: SgayTable,
  inning: number,
  uid: number | undefined,
): SgayHistoryDetail | null => history.historyDetail(table, inning, uid);
