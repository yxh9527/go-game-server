import { roomFee } from "../../core/seat/room-fee";
import type {
  NiuniuTable,
  NiuniuPlayer,
  NiuniuSession,
  NiuniuIO,
  NiuniuInfo,
  NiuniuSettlement,
  NiuniuHistoryRequest,
  NiuniuHistoryPayload,
} from "./types";
import type { GameSend } from "../../core/game-types";
import { shuffleAndCut } from "../../core/cards/deck";
import * as history from "./room-history";
import { beforeWagerDeadline } from "../../core/wager";
import { PUSH as MSG } from "./messages";
import { PUSH } from "../../messages";
import { evaluate, compareHands, logicalCards, rank } from "./hand";
import * as robot from "./robot";
import * as features from "../../core/room/features";
import * as fair from "../../core/fair/fair-code";
import { userInfoOf, publicSeat } from "../../core/room/member";
import { walletOf } from "../../wallet/index";
import { usesLottery } from "../../core/hundred/finance";
import {
  dealNiuniuInitialHoles,
  ensureNiuniuDealControllable,
  ensureNiuniuReservedOrForceLose,
  hasLiveHuman,
  humanNetScore,
} from "../../core/control/seat/niuniu-control";

const rules = (table: NiuniuTable) => table.hand?.rules || table.roomRules;

export function timeConfig(table: NiuniuTable) {
  const r = rules(table);
  return {
    grabBankerTime: r.grabBankerTime,
    raiseTime: r.raiseTime,
    fastTime: r.fastTime,
    preFlopCardShowTime: 1000,
    bankerShowTime: 3000,
    settleTime: r.settleTime,
    fastMode: r.fastLook,
    settleAndMoveTime: 4000,
  };
}
const players = (table: NiuniuTable) => table.hand?.players || [];
const owner = (table: NiuniuTable, uid: number | undefined) =>
  players(table).find((p) => p.uid === Number(uid));
const sendUser = (io: NiuniuIO, uid: number, id: number, data: unknown): void => {
  io.sendUser?.(uid, id, data);
};
export const gameState = (table: NiuniuTable): string =>
  table.hand
    ? { grab: "DEAL_PERFLOP", banker: "CONFIRM_BANKER", bet: "XIAN_RAISE", show: "RUBBING_CARDS" }[
        table.hand.stage
      ] || "NONE"
    : "NONE";
// Internal laiZi is a zero-based card rank; SHOW_LAIZI and ROOM_INFO use A=1..K=13.
export const laiZiValue = (table: NiuniuTable) =>
  table.playMode === 7 && table.hand ? rank(table.hand.laiZi) : -1;
function visibleCards(table: NiuniuTable, p: NiuniuPlayer, uid: number | undefined): number[] {
  if (p.shown) return p.hole.slice();
  if (p.uid !== Number(uid)) return [];
  return p.hole.slice(0, table.hand!.stage === "show" ? 5 : rules(table).seeCardNo);
}
function niuInfo(table: NiuniuTable, p: NiuniuPlayer, uid: number | undefined): NiuniuInfo {
  const cards = visibleCards(table, p, uid);
  const shown = cards.length === 5;
  return {
    playerId: p.uid,
    cardList: cards,
    niuJi: shown ? p.result.niuJi : 0,
    niuType: shown ? p.result.niuType : 0,
    belv: shown ? p.result.belv : 0,
    cardType: shown ? p.result.cardType : "NONE",
    qilaiCardType: shown ? p.result.qilaiCardType : "NONE",
    combinationsCard: shown ? p.result.combinationsCard.slice() : [],
    handCardListWithLaiZi: shown ? logicalCards(p.result) : cards.slice(),
  };
}

export function grabMax(table: NiuniuTable, p: NiuniuPlayer): number {
  if (p.openingPoint < rules(table).grabBankerPoint) return 0;
  const max = Math.floor(
    p.openingPoint / Math.max(1, table.ante * rules(table).bettingMultiples[0]),
  );
  return Math.min(max, rules(table).grabBankerMax);
}
export function betOptions(table: NiuniuTable, p: NiuniuPlayer): number[] {
  const hand = table.hand!;
  const factor = table.ante * hand.bankerMultiple;
  const allowed = rules(table).bettingMultiples.filter((n) => factor * n <= p.openingPoint);
  // The original UI has a group for each supported number of buttons. A
  // short-stacked player still has the minimum bet, with loss capped at chips.
  return allowed.length ? allowed : [rules(table).bettingMultiples[0]];
}

export function snapshot(table: NiuniuTable, session: NiuniuSession) {
  const uid = session.userId,
    hand = table.hand;
  const me = owner(table, uid);
  return {
    gameState: gameState(table),
    currentInning: table.currentInning,
    gameStart: Boolean(hand),
    roomStart: true,
    timeConfig: timeConfig(table),
    leftTime: hand ? Math.max(0, hand.deadline - Date.now()) : 0,
    uidList: players(table).map((p) => p.uid),
    grabBanker: me ? me.grab !== null : false,
    raisePoint: me ? me.bet !== null : false,
    memberDeskInfos: table.members.map((member) => {
      const p = owner(table, member.uid),
        info = userInfoOf(member);
      const cards = p ? visibleCards(table, p, uid) : [];
      return {
        ...publicSeat(member),
        name: info.name,
        icon: info.icon,
        remarkName: info.remarkName,
        sex: info.sex,
        regionCode: info.regionCode,
        isOnLine: !member.pendingDeparture && !member.disconnected,
        banker: p?.uid === hand?.bankerUid,
        cardIndex: -1,
        grabBankerMax: p ? grabMax(table, p) : 0,
        grabBankerPoint: p?.grab ?? -1,
        raiseMultiples: p?.bet ?? -1,
        bettingMultiples:
          p && hand?.stage === "bet" && p.uid !== hand.bankerUid ? betOptions(table, p) : [],
        autoStrategyState: Boolean(member.niuniuAuto?.status),
        qznnShowCard: p?.shown || false,
        pingPaiDone: p?.combined || false,
        niuInfo: p
          ? niuInfo(table, p, uid)
          : {
              playerId: member.uid,
              cardList: [],
              combinationsCard: [],
              handCardListWithLaiZi: [],
              niuJi: 0,
              niuType: 0,
            },
        handPais: cards,
        formingCard: { cards, handCardListWithLaiZi: cards },
      };
    }),
  };
}
export function pushSnapshot(send: GameSend, table: NiuniuTable, session: NiuniuSession): void {
  send(MSG.CONFIG, timeConfig(table));
  send(2225, Boolean(table.members.find((m) => m.uid === session.userId)?.standAfterRound));
  if (table.hand) {
    table.hand.viewers.add(Number(session.userId));
    fair.watchFairHand(table, session.userId);
    send(PUSH.NIUNIU_INNING_BEGIN_INFO, snapshot(table, session));
    if (table.playMode === 7) send(MSG.LAIZI, laiZiValue(table));
  }
}

export function begin(
  io: NiuniuIO,
  table: NiuniuTable,
  now = Date.now(),
  deckOverride?: number[],
): void {
  const members = table.members.filter(
    (p) => p.point > 0 && !p.carryDeadline && !p.pendingDeparture,
  );
  if (members.length < 2) {
    table.phase = "idle";
    return;
  }
  const { deck, cutCardIndex } = deckOverride
    ? { deck: deckOverride, cutCardIndex: 0 }
    : shuffleAndCut(Array.from({ length: table.playMode === 7 ? 55 : 52 }, (_, i) => i));
  const laiZi = table.playMode === 7 ? Math.floor(Math.random() * 13) : -1;
  table.currentInning++;
  table.phase = "playing";
  const handRules = structuredClone(rules(table));
  table.hand = {
    rules: handRules,
    behaviorVersion: 1,
    stage: "grab",
    deck,
    cutCardIndex,
    laiZi,
    players: [],
    bankerUid: 0,
    bankerMultiple: 1,
    pot: 0,
    viewers: new Set([...(table.observers || []), ...members].map((p) => Number(p.uid))),
    deadline: now + 1000 + rules(table).grabBankerTime + 500,
    earliest: now + 1000,
    botActAt: now + 1500,
  };
  table.hand.players = members.map((member) => {
    member.state = 4;
    member.totalBet = 0;
    return {
      uid: member.uid,
      pos: member.pos,
      name: member.name,
      icon: member.icon,
      bot: member.bot,
      member,
      hole: [] as number[],
      openingPoint: member.point,
      grab: null,
      bet: null,
      shown: false,
      combined: false,
      result: undefined as unknown as ReturnType<typeof evaluate>,
    };
  });
  dealNiuniuInitialHoles(table, deck);
  ensureNiuniuDealControllable(io, table);
  features.beginHandStats(table, table.hand.players);
  // Fair commit is deferred until settle: PrePay may force-lose and rewrite
  // unshown cards; commit once with final cards (same as hundred games).
  io.forEachPlayer?.((session: NiuniuSession) => {
    if ((session.niuniuHydrateUntil ?? 0) > now) {
      io.send!(session.ws, PUSH.NIUNIU_INNING_BEGIN_INFO, snapshot(table, session));
    } else {
      io.send!(session.ws, PUSH.NIUNIU_CURRENT_INNING_BEGIN_INFO, {
        currentInning: table.currentInning,
        uidList: members.map((p) => p.uid),
        roomStart: true,
      });
    }
  });
  io.broadcast(MSG.CONFIG, timeConfig(table));
  if (cutCardIndex) io.broadcast(PUSH.QIPAI_RESULT, { pos: -1, cutCardIndex });
  if (table.playMode === 7) io.broadcast(MSG.LAIZI, laiZiValue(table));
  io.forEachPlayer?.((session: NiuniuSession) =>
    io.send!(
      session.ws,
      MSG.DEAL,
      players(table).map((p) => {
        const cards = visibleCards(table, p, session.userId);
        return {
          uid: p.uid,
          pos: p.pos,
          grabBankerMax: grabMax(table, p),
          cardList: cards,
          formingCard: { cards, handCardListWithLaiZi: cards },
          grabBankerPoint: -1,
        };
      }),
    ),
  );
}

export function grab(
  io: NiuniuIO,
  table: NiuniuTable,
  uid: number | undefined,
  count: unknown,
  now = Date.now(),
  automatic = false,
): boolean {
  const p = owner(table, uid),
    hand = table.hand;
  if (
    !p ||
    !hand ||
    table.phase !== "playing" ||
    table.closing ||
    hand.settled ||
    (!automatic && p.member.pendingDeparture) ||
    hand.stage !== "grab" ||
    !beforeWagerDeadline(hand.deadline, now) ||
    p.grab !== null ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > grabMax(table, p)
  )
    return false;
  p.grab = count;
  p.manualGrab = !automatic;
  io.broadcast(MSG.GRAB, [{ playerId: p.uid, count }]);
  return true;
}
function selectBanker(io: NiuniuIO, table: NiuniuTable, now: number): void {
  const hand = table.hand!;
  const top = Math.max(...hand.players.map((p) => p.grab || 0));
  const candidates = hand.players.filter((p) => (p.grab || 0) === top);
  const banker = candidates[Math.floor(Math.random() * candidates.length)];
  hand.bankerUid = banker.uid;
  hand.bankerMultiple = Math.max(1, banker.grab || 0);
  hand.stage = "banker";
  hand.deadline = now + 3500;
  io.broadcast(
    MSG.BANKER,
    hand.players.map((p) => ({
      playerId: p.uid,
      banker: p === banker,
      cardIndex: -1,
      point: p.member.point,
    })),
  );
}
function openBetting(io: NiuniuIO, table: NiuniuTable, now: number): void {
  const hand = table.hand!;
  hand.stage = "bet";
  hand.deadline = now + rules(table).raiseTime + 500;
  hand.earliest = now + 700;
  hand.botActAt = now + 900;
  io.forEachPlayer?.((session: NiuniuSession) => {
    const p = owner(table, session.userId);
    io.send!(session.ws, MSG.RAISE, {
      bankerId: hand.bankerUid,
      bettingType: 2,
      bettingMultiples: p && p.uid !== hand.bankerUid ? betOptions(table, p) : [],
      doublePoint: rules(table).doublePoint,
      gameStatus: "XIAN_RAISE",
    });
  });
  // 3608 updates multipliers only. The unmodified client opens its betting
  // controls on the separate 3263 phase event.
  io.broadcast(PUSH.BRNN_GAME_STATE_PUSH, "XIAN_RAISE");
}
export function bet(
  io: NiuniuIO,
  table: NiuniuTable,
  uid: number | undefined,
  multiple: unknown,
  now = Date.now(),
  automatic = false,
): boolean {
  const p = owner(table, uid),
    hand = table.hand;
  if (
    !p ||
    !hand ||
    table.phase !== "playing" ||
    table.closing ||
    hand.settled ||
    (!automatic && p.member.pendingDeparture) ||
    hand.stage !== "bet" ||
    !beforeWagerDeadline(hand.deadline, now) ||
    p.uid === hand.bankerUid ||
    p.bet !== null ||
    typeof multiple !== "number" ||
    !Number.isSafeInteger(multiple) ||
    multiple <= 0 ||
    !betOptions(table, p).includes(multiple) ||
    !Number.isSafeInteger(table.ante * hand.bankerMultiple * multiple) ||
    table.ante * hand.bankerMultiple * multiple <= 0 ||
    table.ante * hand.bankerMultiple * multiple > p.member.point
  )
    return false;
  p.manualBet = !automatic;
  p.aboveMinimumBet = !automatic && multiple > Math.min(...betOptions(table, p));
  p.bet = multiple;
  io.broadcast(MSG.BET, [
    { playerId: p.uid, multiple, multipleAnte: table.ante * multiple, point: p.member.point },
  ]);
  return true;
}
function reveal(io: NiuniuIO, table: NiuniuTable, now: number): void {
  const hand = table.hand!;
  hand.stage = "show";
  hand.deadline = now + rules(table).fastTime + 1000;
  hand.earliest = now + 2000;
  hand.botActAt = now + 1600;
  io.forEachPlayer?.((session: NiuniuSession) => {
    const p = owner(table, session.userId);
    io.send!(session.ws, MSG.REVEAL, {
      niuInfo: p ? niuInfo(table, p, p.uid) : {},
      leftTime: rules(table).fastTime,
    });
  });
}
export function show(io: NiuniuIO, table: NiuniuTable, uid: number | undefined): boolean {
  const p = owner(table, uid);
  if (!p || table.hand?.stage !== "show" || p.shown) return false;
  p.shown = true;
  io.broadcast(MSG.SHOW, { uid: p.uid, niuInfo: niuInfo(table, p, p.uid) });
  return true;
}
export function combine(io: NiuniuIO, table: NiuniuTable, uid: number | undefined): boolean {
  const p = owner(table, uid);
  if (!p || table.hand?.stage !== "show" || p.combined) return false;
  p.combined = true;
  io.broadcast(MSG.COMBINE, { uid: p.uid, pingPaiDone: true });
  return true;
}

// Pure settlement: all liabilities are bounded by opening chips, winner gains
// by their own opening chips; banker pays stronger winning hands first.
export function payouts(table: NiuniuTable): Map<number, number> {
  const hand = table.hand!,
    banker = owner(table, hand.bankerUid)!;
  const scores = new Map(hand.players.map((p) => [p.uid, 0]));
  let bank = banker.openingPoint;
  const winners: { p: NiuniuPlayer; amount: number }[] = [];
  for (const p of hand.players) {
    if (p === banker) continue;
    const won = compareHands(p.result, banker.result) > 0;
    // Retain the original arithmetic behavior of a not-yet-set wager (null).
    const multiple = p.bet === null ? 0 : p.bet;
    const factor = table.ante * hand.bankerMultiple * multiple;
    const amount = Math.min(
      p.openingPoint,
      Math.floor(factor * (won ? p.result.belv : banker.result.belv)),
    );
    if (won) winners.push({ p, amount });
    else {
      scores.set(p.uid, -amount);
      bank += amount;
    }
  }
  winners.sort((a, b) => compareHands(b.p.result, a.p.result) || a.p.pos - b.p.pos);
  for (const { p, amount } of winners) {
    const win = Math.min(amount, bank);
    scores.set(p.uid, win);
    bank -= win;
  }
  scores.set(banker.uid, bank - banker.openingPoint);
  // The banker's own net win is also capped by its opening bankroll. Return
  // the excess to losing players, proportionally with deterministic odd chips.
  const excess = Math.max(0, scores.get(banker.uid)! - banker.openingPoint);
  if (excess > 0) {
    const losers = hand.players.filter((p) => scores.get(p.uid)! < 0);
    const loss = losers.reduce((sum, p) => sum - scores.get(p.uid)!, 0);
    let left = excess;
    losers.forEach((p, i) => {
      const refund =
        i === losers.length - 1
          ? left
          : Number((BigInt(excess) * BigInt(-scores.get(p.uid)!)) / BigInt(loss));
      scores.set(p.uid, scores.get(p.uid)! + refund);
      left -= refund;
    });
    scores.set(banker.uid, banker.openingPoint);
  }
  return scores;
}
/** Sync live holes into deck, then commit fair proof once (final cards only). */
function commitFinalFairHand(io: NiuniuIO, table: NiuniuTable): void {
  const hand = table.hand;
  if (!hand) return;
  const holeCount = 5;
  for (let i = 0; i < hand.players.length; i += 1) {
    const hole = hand.players[i]!.hole;
    for (let j = 0; j < hole.length; j += 1) hand.deck[i * holeCount + j] = hole[j]!;
  }
  fair.beginFairHand(io, table, hand.players, holeCount);
}

function finishSettle(io: NiuniuIO, table: NiuniuTable, now = Date.now()): void {
  const hand = table.hand;
  if (!hand || hand.settled) return;
  // Sequence: cards final → commit fair → settle/broadcast (PrePay already done).
  commitFinalFairHand(io, table);
  hand.settled = true;
  const scores = payouts(table);
  const results = hand.players.map((p): NiuniuSettlement => {
    const gross = scores.get(p.uid)!;
    const tax = roomFee(gross);
    const score = gross - tax;
    p.member.point += score;
    p.member.state = 2;
    return {
      ...niuInfo(table, { ...p, shown: true }, p.uid),
      uid: p.uid,
      pos: p.pos,
      handPais: p.hole.slice(),
      showCards: p.hole.slice(),
      banker: p.uid === hand.bankerUid,
      grabBankerPoint: p.grab || 0,
      raiseMultiple: p.bet || 0,
      multipleAnte: table.ante * (p.bet || 0),
      tax,
      xiaZhuData: Math.abs(score),
      insurance: 0,
      score,
      point: p.member.point,
    };
  });
  hand.pot = results.reduce((sum, p) => sum + Math.max(0, p.score + (p.tax || 0)), 0);
  io.broadcast(MSG.SETTLE, results);
  features.finishHandStats(table, results);
  fair.finishFairHand(table, results);
  history.record(table, hand, results);
  for (const p of hand.players) {
    const auto = p.member.niuniuAuto;
    if (!auto?.status) continue;
    const profit = p.member.point - auto.startPoint;
    const stopWin = auto.stopWinAmt ?? 0,
      stopLose = auto.stopLoseAmt ?? 0;
    if ((stopWin > 0 && profit >= stopWin * 100) || (stopLose > 0 && profit <= -stopLose * 100)) {
      auto.status = 0;
      p.member.standAfterRound = true;
      io.broadcast(MSG.AUTO_STATUS, { uid: p.uid, status: 0 });
    }
  }
  table.hand = null;
  table.phase = "starting";
  table.startAt = now + rules(table).settleTime;
  features.pushRanking({ table, io });
}

/**
 * Lottery path may finish only when the natural win is reserved, or the human
 * no longer needs pool funding (natural lose / successful forceLose).
 * Unfunded natural wins keep the hand and inning for reconciliation.
 */
function niuniuLotteryMayFinish(table: NiuniuTable): boolean {
  const hand = table.hand;
  if (!hand) return false;
  if (humanNetScore(table) <= 0) return true;
  return hand.seatReserveOutcome != null;
}

export function settle(io: NiuniuIO, table: NiuniuTable, now = Date.now()): void | Promise<void> {
  const hand = table.hand;
  if (!hand || hand.settled) return;
  if (hand.controlTask) return hand.controlTask;

  const wallet = walletOf(io);
  if (usesLottery(wallet, table as never) && hasLiveHuman(table)) {
    // Product sequence: PrePay natural → on fail break unseen cards → commit fair → broadcast.
    // Do not run pool-control card swaps before PrePay.
    const task = (async () => {
      try {
        await ensureNiuniuReservedOrForceLose(io, table);
      } catch (error) {
        io.log?.error?.("Niuniu seat PrePay path failed; holding hand without settle", error);
        if (table.hand) table.hand.controlTask = null;
        throw error;
      }
      try {
        if (!table.hand || table.hand.settled) return;
        if (!niuniuLotteryMayFinish(table)) {
          io.log?.error?.(
            "Niuniu PrePay refused and forceLose failed; keeping hand (no duplicate PrePay, no next hand)",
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
    hand.controlTask = task;
    return task;
  }
  finishSettle(io, table, now);
}

export function tick(io: NiuniuIO, table: NiuniuTable, now: number): void | Promise<void> {
  const hand = table.hand;
  if (!hand) return;
  if (hand.controlTask) return hand.controlTask;
  if (now >= hand.botActAt) {
    for (const p of hand.players) {
      const auto = p.member.niuniuAuto;
      if (!p.bot && !p.member.pendingDeparture && !auto?.status) continue;
      const visible = visibleCards(table, p, p.uid);
      // Only the initial known cards determine the configured auto strategy.
      const initial = p.hole.slice(0, rules(table).seeCardNo);
      const special = initial.length >= 3 && initial.every((c) => c >= 52 || c % 13 >= 9);
      const policy = auto?.status
        ? {
            grab: special ? auto.specialGrabBank : auto.tenGrabBank,
            multiple: special ? auto.specialMultiple : auto.tenMultiple,
          }
        : null;
      if (hand.stage === "grab" && p.grab === null)
        grab(
          io,
          table,
          p.uid,
          robot.choose({
            cards: visible,
            grabMax: grabMax(table, p),
            phase: "grab",
            auto: policy,
            context: p.bot && !policy ? robot.decisionContext(table, p) : null,
          }),
          now,
          true,
        );
      if (hand.stage === "bet" && p.bet === null && p.uid !== hand.bankerUid)
        bet(
          io,
          table,
          p.uid,
          robot.choose({
            cards: visible,
            multiples: betOptions(table, p),
            phase: "bet",
            auto: policy,
            context: p.bot && !policy ? robot.decisionContext(table, p) : null,
          }),
          now,
          true,
        );
      if (hand.stage === "show") show(io, table, p.uid);
    }
    hand.botActAt = now + 700;
  }
  const expired = now >= hand.deadline;
  if (hand.stage === "grab") {
    if (expired)
      for (const p of hand.players)
        if (p.grab === null) grab(io, table, p.uid, 0, hand.deadline - 1, true);
    if (now >= hand.earliest && hand.players.every((p) => p.grab !== null))
      selectBanker(io, table, now);
  } else if (hand.stage === "banker" && expired) openBetting(io, table, now);
  else if (hand.stage === "bet") {
    if (expired)
      for (const p of hand.players)
        if (p.uid !== hand.bankerUid && p.bet === null)
          bet(io, table, p.uid, betOptions(table, p)[0], hand.deadline - 1, true);
    if (
      now >= hand.earliest &&
      hand.players.every((p) => p.uid === hand.bankerUid || p.bet !== null)
    )
      reveal(io, table, now);
  } else if (hand.stage === "show") {
    if (expired) for (const p of hand.players) show(io, table, p.uid);
    if (now >= hand.earliest && hand.players.every((p) => p.shown)) return settle(io, table, now);
  }
}

export function historyPayload(
  table: NiuniuTable,
  body: NiuniuHistoryRequest,
  uid: number | undefined,
): NiuniuHistoryPayload {
  return history.query(table, body, uid);
}
