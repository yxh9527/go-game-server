import { roomFee } from "../../core/seat/room-fee";
import type {
  SssTable,
  SssPlayer,
  ArrangedSssPlayer,
  SssSession,
  SssIO,
  SssPlan,
  SssArrangeRequest,
  SssDealRow,
  SssSettlement,
  SssHistoryRequest,
  SssHistoryPayload,
} from "./types";
import type { GameSend } from "../../core/game-types";
import type { HandResult } from "./hand";
import { shuffleAndCut } from "../../core/cards/deck";
import { PUSH as COMMON_PUSH } from "../../messages";
import * as history from "./room-history";
import { PUSH } from "./messages";
import * as handLogic from "./hand";
import * as robot from "./robot";
import { comparison } from "./comparison";
import * as features from "../../core/room/features";
import * as fair from "../../core/fair/fair-code";
import { publicSeat } from "../../core/room/member";
import { walletOf } from "../../wallet/index";
import { usesLottery } from "../../core/hundred/finance";
import {
  dealSssInitialHoles,
  ensureSssDealControllable,
  ensureSssReservedOrForceLose,
  hasLiveHuman,
  humanNetScore,
} from "../../core/control/seat/sss-control";
export { comparison } from "./comparison";
const rules = (table: SssTable) => table.hand?.rules || table.roomRules;
const owner = (table: SssTable, uid: number | undefined) =>
  table.hand?.players.find((p) => p.uid === Number(uid));
export const gameState = (table: SssTable) =>
  table.hand ? (table.hand.settled ? "COMPARE_HANDS" : "ARRANGE_HANDS") : "NONE";

function dealRow(
  table: SssTable,
  p: SssPlayer,
  uid: number | undefined,
  now = Date.now(),
): SssDealRow {
  const own = p.uid === Number(uid),
    result = p.result,
    arranged = Boolean(result);
  const visible = own || table.hand!.settled;
  const natural = own && !arranged && p.options[0]?.specialType ? p.options[0] : null;
  // The original panel auto-acknowledges special hands when frontType is
  // absent, and its special deal animation reads these three arrays directly.
  const options = natural
    ? [
        {
          front: natural.front,
          middle: natural.middle,
          back: natural.back,
          specialType: natural.specialType,
        },
      ]
    : p.options;
  return {
    uid: p.uid,
    pos: p.pos,
    tuoguanStatus: false,
    hasArranged: arranged,
    arrangedLastTime: arranged ? 0 : Math.max(0, (p.deadline ?? table.hand!.deadline) - now),
    arrangedCount: p.extensionsLeft || 0,
    cardList: own ? p.hole.slice() : null,
    handPais: own ? p.hole.slice() : null,
    arrangementOptions: own && !arranged ? options : null,
    frontCards: visible && arranged ? p.front : natural?.front || [],
    middleCards: visible && arranged ? p.middle : natural?.middle || [],
    backCards: visible && arranged ? p.back : natural?.back || [],
    horseCardPosition: result ? result.horseCardPosition : 0,
    horseCardPositionIndex: result ? result.horseCardPositionIndex : -1,
    ...(visible && arranged ? { evalResult: p.result } : {}),
  };
}
type SnapshotMember = ReturnType<typeof publicSeat> & {
  handPais: number[] | null;
  hasArranged: boolean;
  arrangementOptions: SssDealRow["arrangementOptions"];
  frontCards?: number[];
  middleCards?: number[];
  backCards?: number[];
  evalResult?: HandResult | null;
};
export function snapshot(table: SssTable, session: SssSession) {
  const hand = table.hand;
  return {
    gameState: gameState(table),
    currentInning: table.currentInning,
    gameStart: Boolean(hand),
    roomStart: true,
    uidList: hand?.players.map((p) => p.uid) || [],
    leftTime: hand ? Math.max(0, hand.deadline - Date.now()) : 0,
    memberDeskInfos: table.members.map((m): SnapshotMember => {
      const p = owner(table, m.uid);
      return {
        ...publicSeat(m),
        ...(p
          ? dealRow(table, p, session.userId)
          : {
              handPais: null,
              hasArranged: true,
              arrangementOptions: null,
              frontCards: [],
              middleCards: [],
              backCards: [],
            }),
      };
    }),
    ...(hand?.settled ? { compareResult: hand.comparison } : {}),
  };
}
export function pushSnapshot(send: GameSend, table: SssTable, session: SssSession): void {
  if (table.hand) {
    table.hand.viewers.add(Number(session.userId));
    fair.watchFairHand(table, session.userId);
    send(PUSH.SNAPSHOT, snapshot(table, session));
  }
  send(PUSH.STATE, gameState(table));
}
export function begin(io: SssIO, table: SssTable, now = Date.now(), deckOverride?: number[]): void {
  const members = table.members.filter(
    (p) => p.point > 0 && !p.carryDeadline && !p.pendingDeparture,
  );
  if (members.length < 2) {
    table.phase = "idle";
    return;
  }
  const { deck, cutCardIndex } = deckOverride
    ? { deck: deckOverride, cutCardIndex: 0 }
    : shuffleAndCut(handLogic.deckFor(table.playMode));
  table.currentInning++;
  table.phase = "playing";
  table.hand = {
    rules: structuredClone(table.roomRules),
    behaviorVersion: 1,
    deck,
    cutCardIndex,
    players: [],
    settled: false,
    deadline: now + rules(table).arrangeTime * 1000 + 4500,
    earliest: now + 6500,
    viewers: new Set([...(table.observers || []), ...members].map((p) => Number(p.uid))),
  };
  table.hand.players = members.map((member) => {
    member.state = 4;
    member.totalBet = 0;
    return {
      uid: member.uid,
      pos: member.pos,
      name: member.name,
      icon: member.icon,
      member,
      bot: member.bot,
      hole: [] as number[],
      openingPoint: member.point,
      options: [],
      result: null,
      deadline: table.hand!.deadline,
      extensionsLeft: rules(table).arrangeExtendCount,
      arrangementExtensions: 0,
      actAt: now + robot.thinkTime(),
    };
  });
  dealSssInitialHoles(table, deck);
  ensureSssDealControllable(io, table);
  features.beginHandStats(table, table.hand.players);
  // Fair commit is deferred until settle: PrePay may force-lose and rewrite
  // unshown bot holes; commit once with final cards (same as hundred games).
  io.broadcast(PUSH.BEGIN, {
    currentInning: table.currentInning,
    roomStart: true,
    uidList: members.map((p) => p.uid),
  });
  if (cutCardIndex) io.broadcast(COMMON_PUSH.QIPAI_RESULT, cutCardIndex);
  io.broadcast(PUSH.STATE, "DEAL_PERFLOP");
  io.forEachPlayer?.((s) =>
    io.send!(
      s.ws,
      PUSH.DEAL,
      table.hand!.players.map((p) => dealRow(table, p, s.userId, now)),
    ),
  );
  io.broadcast(PUSH.STATE, "ARRANGE_HANDS");
}
function legalPlan(hole: readonly number[], body: SssArrangeRequest): body is SssPlan {
  return handLogic.validArrangement(hole, body.front, body.middle, body.back);
}
export function arrange(
  io: SssIO,
  table: SssTable,
  uid: number | undefined,
  body: SssArrangeRequest,
  automatic = false,
): boolean {
  const p = owner(table, uid),
    hand = table.hand;
  if (!p || !hand || hand.settled || p.result || !legalPlan(p.hole, body)) return false;
  p.front = body.front.slice();
  p.middle = body.middle.slice();
  p.back = body.back.slice();
  p.result = handLogic.evaluate(p.front, p.middle, p.back);
  // Native clients can auto-confirm special hands. This records transport
  // origin, not a claim that a human manually arranged every submitted hand.
  p.clientSubmittedArrangement = !automatic;
  // A legal thirteen-card multiset may be a foul. The rules score a foul as
  // a loss; accepting it does not substitute or silently reorder user cards.
  io.broadcast(PUSH.ARRANGE, {
    uid: p.uid,
    roomId: table.roomId,
    hasArranged: true,
    arrangedLastTime: 0,
    arrangedCount: 0,
    horseCardPosition: p.result.horseCardPosition,
    horseCardPositionIndex: p.result.horseCardPositionIndex,
  });
  return true;
}
export function addTime(
  io: SssIO,
  table: SssTable,
  uid: number | undefined,
  now = Date.now(),
): boolean {
  const p = owner(table, uid),
    hand = table.hand;
  if (
    !p ||
    !hand ||
    hand.settled ||
    p.result ||
    now >= (p.deadline ?? hand.deadline) ||
    !(p.extensionsLeft > 0)
  )
    return false;
  p.extensionsLeft--;
  p.arrangementExtensions = (p.arrangementExtensions || 0) + 1;
  p.deadline += rules(table).arrangeExtendSeconds * 1000;
  hand.deadline = Math.max(hand.deadline, p.deadline);
  io.broadcast(PUSH.TIME, {
    uid: p.uid,
    arrangedLastTime: p.deadline - now,
    arrangedCount: p.extensionsLeft,
  });
  return true;
}
function allArranged(players: SssPlayer[]): players is ArrangedSssPlayer[] {
  return players.every((player) => Boolean(player.result));
}
/** Sync live holes into deck, then commit fair proof once (final cards only). */
function commitFinalFairHand(io: SssIO, table: SssTable): void {
  const hand = table.hand;
  if (!hand) return;
  const holeCount = 13;
  for (let i = 0; i < hand.players.length; i += 1) {
    const hole = hand.players[i]!.hole;
    for (let j = 0; j < hole.length; j += 1) hand.deck[i * holeCount + j] = hole[j]!;
  }
  fair.beginFairHand(io, table, hand.players, holeCount);
}

function finishSettle(io: SssIO, table: SssTable, now = Date.now()): boolean {
  const hand = table.hand;
  if (!hand || hand.settled || !allArranged(hand.players)) return false;
  // Sequence: cards final → commit fair → settle/broadcast (PrePay already done).
  commitFinalFairHand(io, table);
  const result = comparison({ ante: table.ante, hand: { players: hand.players } });
  const specialPlayers = hand.players.filter((p) => p.result.hasSpecialType).length;
  const animationTime =
    3500 +
    hand.players.length * 1200 +
    specialPlayers * 400 +
    result.scoopRelations.length * 700;
  hand.settled = true;
  hand.comparison = result;
  hand.deadline = now + Math.min(14000, Math.max(rules(table).settleTime, animationTime));
  const results = hand.players.map((p): SssSettlement => {
    const gross = result.scoreMap[p.uid];
    const tax = roomFee(gross);
    const score = gross - tax;
    result.scoreMap[p.uid] = result.playerStatsMap[p.uid].score = score;
    p.member.point += score;
    p.member.state = 2;
    return {
      uid: p.uid,
      pos: p.pos,
      point: p.member.point,
      score,
      tax,
      xiaZhuData: Math.abs(score),
      handPais: p.hole.slice(),
      showCards: p.hole.slice(),
      frontCards: p.front!,
      middleCards: p.middle!,
      backCards: p.back!,
      evalResult: result.playerResults[p.uid],
      totalWater: result.totalWaterMap[p.uid],
    };
  });
  for (const row of result.specialResults) row.specialScore = { ...result.scoreMap };
  for (const row of result.scoopRelations) {
    row[2] = result.scoreMap[row[0]];
    row[3] = result.scoreMap[row[1]];
  }
  hand.results = results;
  hand.pot = results.reduce((sum, p) => sum + Math.max(0, p.score + (p.tax || 0)), 0);
  features.finishHandStats(table, results);
  fair.finishFairHand(table, results);
  history.record(table, hand, results);
  io.broadcast(PUSH.STATE, "COMPARE_HANDS");
  io.broadcast(PUSH.SETTLE, results);
  io.broadcast(PUSH.COMPARE, {
    roomId: table.roomId,
    currentInning: table.currentInning,
    compareResult: result,
  });
  features.pushRanking({ table, io });
  return true;
}
function sssLotteryMayFinish(table: SssTable): boolean {
  const hand = table.hand;
  if (!hand) return false;
  if (humanNetScore(table) <= 0) return true;
  return hand.seatReserveOutcome != null;
}

export function settle(
  io: SssIO,
  table: SssTable,
  now = Date.now(),
): boolean | Promise<void> {
  const hand = table.hand;
  if (!hand || hand.settled || !allArranged(hand.players)) return false;
  if (hand.controlTask) return hand.controlTask;

  const wallet = walletOf(io);
  if (usesLottery(wallet, table as never) && hasLiveHuman(table)) {
    // Product sequence: PrePay natural → on fail upgrade bot / clamp → commit fair → broadcast.
    // Do not run pool-control card swaps before PrePay.
    const task = (async () => {
      try {
        await ensureSssReservedOrForceLose(io, table);
      } catch (error) {
        io.log?.error?.("Sss seat PrePay path failed; holding hand without settle", error);
        if (table.hand) table.hand.controlTask = null;
        throw error;
      }
      try {
        if (!table.hand || table.hand.settled) return;
        if (!sssLotteryMayFinish(table)) {
          io.log?.error?.(
            "Sss PrePay refused and forceLose failed; keeping hand (no duplicate PrePay, no next hand)",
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
  return finishSettle(io, table, now);
}
export function tick(io: SssIO, table: SssTable, now: number): void | Promise<void> {
  const hand = table.hand;
  if (!hand) return;
  if (hand.controlTask) return hand.controlTask;
  if (hand.settled) {
    if (now >= hand.deadline) {
      io.broadcast(PUSH.STATE, "INNER_END");
      table.hand = null;
      table.phase = "starting";
      table.startAt = now + 3000;
    }
    return;
  }
  for (const p of hand.players)
    if (
      !p.result &&
      (now >= (p.deadline ?? hand.deadline) ||
        ((p.bot || p.member.pendingDeparture) && now >= p.actAt))
    ) {
      const option = robot.choose(
        p.options,
        Math.random,
        p.bot ? robot.decisionContext(table, p) : null,
      );
      if (option) arrange(io, table, p.uid, option, true);
    }
  if (now >= hand.earliest && hand.players.every((p) => p.result)) {
    const settled = settle(io, table, now);
    if (settled && typeof settled === "object") return settled;
  }
}
export function historyPayload(
  table: SssTable,
  body: SssHistoryRequest,
  uid: number | undefined,
): SssHistoryPayload {
  return history.query(table, body, uid);
}
