import * as features from "../room/features";
import { publicSeat } from "../room/member";
import { PUSH } from "../../messages";
import { hasCarry, walletOf, walletSucceeded } from "../../wallet/index";
import type { SeatAdmissionContext, SeatAdmissionGame, SeatCashMember, SeatFundingTable, SeatProtocolContext } from "./types";
import { seatFundingOf } from "./funding-policy";

function aofMinimum(table: SeatFundingTable) {
  return table.roomType === 19 && table.playMode === 9 ? Number(table.aofBet) || 0 : 0;
}

export function autoCarrySettings(table: SeatFundingTable, member?: SeatCashMember) {
  return {
    carryType: member?.autoCarry?.enabled ? 1 : 0,
    carryCustom: member?.autoCarry?.target ?? Math.max(table.carryMin || 0, aofMinimum(table)),
  };
}

export function switchAutoCarry({ table, session, body, send }: SeatProtocolContext) {
  const type = body?.carryType;
  // Automatic carry-out shares 2119 but never authorizes a buy-in.
  if (type !== 0 && type !== 1 && type !== 4) return;
  const member = table.members.find((m) => m.uid === session.userId);
  if (!member || member.bot || member.disconnected || member.pendingDeparture ||
      table.mtt || table.roomType === 101 || seatFundingOf(table) === "wallet") return;
  const reply = (code: number) =>
    send(PUSH.CARRYIN_SWITCH_RES, { code, ...autoCarrySettings(table, member) });
  if (type === 0) {
    if (member.autoCarry) member.autoCarry.enabled = false;
    return reply(0);
  }
  // 2119 already uses score units, unlike the manual 5001 carryIn amount.
  const raw = body?.carryCustom;
  if (typeof raw !== "number") return reply(1);
  // Some panels use floating-point multiplication (e.g. 2.01 * 100).
  const amount = Math.round(raw);
  if (!Number.isSafeInteger(amount) || Math.abs(raw - amount) > 1e-7 ||
      amount <= 0 || amount < (table.carryMin || 0)) return reply(1);
  if (amount < aofMinimum(table)) return reply(3);
  if (amount > (session.wallet ?? 0)) return reply(2);
  // Type 4 edits the target without changing the checkbox. Keep preferences
  // on the resident chair across reconnects, out of public seat snapshots.
  const enabled = type === 1 || member.autoCarry?.enabled === true;
  Object.defineProperty(member, "autoCarry", {
    configurable: true, value: { enabled, target: amount },
  });
  return reply(0);
}

// True delays admission until the authoritative settlement/reservation commits.
// Re-evaluating the difference on the following tick makes a retry idempotent.
export function replenishAfterHand(game: SeatAdmissionGame, ctx: SeatAdmissionContext): boolean {
  const { table, io } = ctx;
  if (table.mtt || seatFundingOf(table) === "wallet") return false;
  const wallet = walletOf(ctx);
  let staged = false;
  for (const member of table.members) {
    const setting = member.autoCarry;
    if (!setting?.enabled || member.bot || member.disconnected || member.standAfterRound ||
        member.pendingDeparture || member.carryDeadline || !hasCarry(member) ||
        !table.roomFeatures?.lastParticipants?.has(member.uid)) continue;
    const deficit = setting.target - member.point;
    if (deficit <= 0) continue;
    // A Lottery payout and a cash reserve use different authorities. Do not
    // append an optional reserve to the transaction settling the old hand.
    if (wallet.settlementPending?.()) return true;
    const session = io.sessionFor?.(member.uid) ||
      (ctx.session?.userId === member.uid ? ctx.session : undefined);
    if (!session || session.bot || session.superseded || session.authenticated === false ||
        wallet.available(session) < deficit) continue;
    if (!walletSucceeded(wallet.reserveCarry(session, member, table, deficit))) continue;
    const confirmed = () => {
      features.recordCarryIn(table, member, deficit);
      game.onAutoCarry?.(member, deficit);
      io.broadcast(PUSH.CARRY_SCORE_RESULT, {
        uid: member.uid, state: 0, carryIn: deficit, carryBalance: setting.target,
      });
      // Native 3230 acknowledges the payment. The same-position 2202 updates
      // the existing seat in place without a room login during settlement.
      io.broadcast(PUSH.JOIN_ROOM, publicSeat(member));
      io.sendUser?.(member.uid, PUSH.GAME_POINT_UPDATE, Number(session.wallet));
    };
    if (wallet.deliver) wallet.deliver(confirmed);
    else confirmed();
    staged = true;
  }
  if (staged) {
    const updateRanking = () => features.pushRanking(ctx);
    if (wallet.deliver) wallet.deliver(updateRanking);
    else updateRanking();
  }
  return staged && !!wallet.authoritative;
}
