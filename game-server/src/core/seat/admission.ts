import type {
  SeatConfigGame,
  SeatConfigTable,
  SeatBaseTable,
  SeatRoomRow,
  SeatCapacityPolicy,
  SeatCreatedTable,
  SeatTickGame,
  SeatTickTable,
  SeatTickContext,
  SeatProtocolGame,
  SeatProtocolTable,
  SeatProtocolSession,
  SeatProtocolContext,
  SeatProtocolTableContext,
  SeatProtocolRequest,
  SeatRoomInfo,
  SeatDepartureGame,
  SeatDepartureContext,
  SeatDepartureTable,
  SeatDepartureSession,
  SeatHandParticipant,
  SeatFundingGame,
  SeatFundingTable,
  SeatFundingSession,
  SeatFundingOptions,
  SeatFundingContext,
  SeatFundingTableContext,
  SeatFundingMember,
  SeatCarryPanel,
  SeatAdmissionContext,
  SeatAdmissionGame,
  SeatCashSession,
} from "./types";
import type { GameTask } from "../game-types";
import {
  credit,
  debit,
  walletOf,
  hasCarry,
  walletRejected,
  walletSucceeded,
} from "../../wallet/index";
import { PUSH, SEND } from "../../messages";
import * as features from "../room/features";
import { carryLeftTime, memberListSeats } from "../room/member";
import * as lifecycle from "../room/lifecycle";
import * as robot from "../robot/robot";
import {
  allowsHumanSeat,
  seatRobotsEnabled,
  shouldSeatBotsVacate,
} from "../robot/policy";
import { seatFundingOf } from "./funding-policy";
import { autoCarrySettings, replenishAfterHand, switchAutoCarry } from "./auto-carry";

function standSeatedBots(game: SeatTickGame, ctx: SeatTickContext): void {
  const table = ctx.table;
  const bots = table.members.filter((member) => member.bot);
  for (const member of bots) {
    const profile = table.robotTraffic?.profiles.get(member.uid!);
    const session = profile?.session || {
      userId: member.uid!,
      name: member.name,
      icon: member.icon,
      bot: true,
      wallet: 0,
    };
    game.onStandUp({
      ...ctx,
      session,
      body: {},
      send() {},
      wallet: walletOf(ctx),
    });
    if (profile) {
      profile.wasSeated = false;
      profile.waitingAt = Date.now();
      profile.canSitAt = Date.now();
      profile.carryAt = 0;
    }
  }
}

/** mode=off: stand seated bots before queueStart/startRound (do not wait robot.tick). */
function clearBotsWhenDisabled(game: SeatTickGame, ctx: SeatTickContext): void {
  const table = ctx.table;
  if (seatRobotsEnabled(table)) return;
  if (table.phase === "playing" || table.hand) return;
  standSeatedBots(game, ctx);
}

/**
 * Humans ≥ 3: after the hand is fully over, mark bots to leave via afterRound.
 * Never fold/stand mid-hand — current hand keeps normal control + settlement.
 */
function markBotsVacateAfterHand(table: SeatTickTable): void {
  if (!shouldSeatBotsVacate(table)) return;
  if (table.phase === "playing" || table.hand) return;
  for (const member of table.members) {
    if (member.bot) member.standAfterRound = true;
  }
}

const INITIAL_CARRY_TIMEOUT_MS = 12_000;

export function flushPartialCarryOut(
  game: SeatAdmissionGame,
  ctx: SeatAdmissionContext,
): Promise<void> | undefined {
  const { table, io } = ctx;
  if (table.partialCarryOutTask) return table.partialCarryOutTask;
  const payout = table.partialCarryOut;
  if (!payout) return;
  const task = (async () => {
    if (!payout.credited) {
      const result = payout.reserved
        ? { ok: true }
        : await credit(payout.session, payout.amount, ctx, { operation: payout });
      if (walletRejected(result)) throw new Error("Partial cash-out rejected");
      payout.credited = true;
      features.recordCarryOut(table, payout.member, payout.amount);
    }
    if (!payout.persisted) {
      await walletOf(ctx).persist!(payout.session);
      payout.persisted = true;
    }
    delete table.partialCarryOut;
    io.sendUser?.(payout.member.uid, PUSH.CARRY_OUT_RES, { status: 1, point: payout.member.point });
    io.sendUser?.(payout.member.uid, PUSH.GAME_POINT_UPDATE, Number(payout.session.wallet));
    game.pushRoomSnapshot(ctx);
  })();
  table.partialCarryOutTask = task;
  task
    .catch((error: unknown) =>
      ctx.runtime?.log?.error(
        "partial cash-out failed; will retry",
        (error as { message?: unknown }).message,
      ),
    )
    .finally(() => {
      if (table.partialCarryOutTask === task) delete table.partialCarryOutTask;
    });
  return task;
}

export function afterRound(
  game: SeatAdmissionGame,
  ctx: SeatAdmissionContext,
): Promise<void> | undefined {
  const { table, io } = ctx;
  walletOf(ctx).releaseFinishedCarries(table);
  if (table.partialCarryOut) return game.flushPartialCarryOut(ctx);
  if (table.admissionTask) return table.admissionTask;
  if (table.phase === "playing" || table.hand) return;
  // Tournament chips/elimination belong to match, not cash-table buy-ins.
  if (Number(table.roomType) === 101) {
    if (table.mtt && !table.hand && table.currentInning! > (table.mtt.checkedInning || 0)) {
      table.mtt.checkedInning = table.currentInning;
      table.mtt.paused = true;
    }
    return;
  }
  lifecycle.syncActivity(table);
  const inning = table.roomFeatures?.settledInning || 0;
  if (!table.roundAdmission) {
    if (!inning || inning <= (table.admissionCheckedInning || 0) || lifecycle.isExpired(table))
      return;
    if (replenishAfterHand(game, ctx)) return Promise.resolve();
    // Settlement finished: if humans ≥ 3, bots leave through this same cash-out path.
    if (shouldSeatBotsVacate(table)) {
      for (const member of table.members) {
        if (member.bot) member.standAfterRound = true;
      }
    }
    const now = Date.now();
    const players = table.members.filter(
      (member) =>
        !(member.carryDeadline! > now && member.point === 0) &&
        (member.disconnected ||
          member.standAfterRound ||
          member.pendingDeparture ||
          game.shouldStandAfterRound(table, member)),
    );
    if (!players.length) {
      table.admissionCheckedInning = inning;
      return;
    }
    // Capture balances after payouts so a failed persistence retry never pays twice.
    table.roundAdmission = {
      inning,
      payouts: players.map((member) => ({
        member,
        amount: member.point,
        credited: false,
        persisted: false,
        removed: false,
      })),
    };
  }
  const check = table.roundAdmission;
  const wallet = walletOf(ctx);
  const task = (async () => {
    for (const payout of check.payouts) {
      if (payout.removed) continue;
      const { member, amount } = payout;
      if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid post-hand seat balance");
      if (!payout.session) {
        payout.session =
          member.departureSession ||
          (member.bot ? table.robotTraffic?.profiles.get(member.uid)?.session : null) ||
          io.sessionFor?.(member.uid) ||
          (ctx.session?.userId === member.uid ? ctx.session : null);
        if (!payout.session) {
          payout.session = {
            userId: member.uid,
            agentId: table.agentId,
            name: member.name,
            icon: member.icon,
            wallet: 0,
          };
          if (!member.bot) {
            try {
              await wallet.load(payout.session);
            } catch (error) {
              delete payout.session;
              throw error;
            }
          }
        }
      }
      if (!payout.credited) {
        if (hasCarry(member)) wallet.releaseCarry(payout.session, member);
        else if (member.bot) payout.session.wallet! += amount;
        else if (amount > 0) {
          const result = await credit(payout.session, amount, ctx, { operation: payout });
          if (walletRejected(result)) throw new Error("Post-hand cash-out rejected");
        }
        payout.credited = true;
        features.recordCarryOut(table, member, amount);
        if (!hasCarry(member)) member.point = 0;
      }
      if (!payout.persisted) {
        if (!member.bot) await wallet.persist!(payout.session);
        payout.persisted = true;
      }
      table.members = table.members.filter((item) => item !== member);
      if (!member.pendingDeparture && !member.disconnected) {
        game.watch(table, member.bot ? { ...payout.session, bot: true } : payout.session);
        if (member.bot) table.observers.find((item) => item.uid === member.uid)!.bot = true;
      }
      payout.removed = true;
      io.broadcast(PUSH.USER_STANDUP_ROOM, member.uid);
      if (!member.bot)
        io.sendUser?.(member.uid, PUSH.GAME_POINT_UPDATE, Number(payout.session.wallet));
    }
    table.admissionCheckedInning = check.inning;
    delete table.roundAdmission;
    if (game.seated(table).length < game.minPeople(table)) table.phase = "idle";
    else queueStart(game as unknown as SeatTickGame, table as unknown as SeatTickTable);
    // ROOM_INFO resets original-client settlement animations. The existing
    // stand-up message is queued by the client until its settlement ends.
    features.pushObservers(ctx);
  })();
  table.admissionTask = task;
  task
    .catch((error: unknown) =>
      ctx.runtime?.log?.error(
        "post-hand cash-out failed; will retry",
        (error as { message?: unknown }).message,
      ),
    )
    .finally(() => {
      if (table.admissionTask === task) delete table.admissionTask;
    });
  return task;
}

export function sit(
  game: SeatFundingGame,
  table: SeatFundingTable,
  session: SeatFundingSession,
  host: unknown,
  opts: SeatFundingOptions = {},
): SeatFundingMember | null | undefined {
  if (lifecycle.isExpired(table)) return null;
  if (table.members.some((item) => item.uid === session.userId)) {
    return table.members.find((item) => item.uid === session.userId);
  }
  if (!allowsHumanSeat(table, session)) return null;
  const buyIn =
    opts.buyIn !== undefined ? Math.max(Number(opts.buyIn) || 0, 0) : game.buyIn(table, session);
  Object.defineProperty(session, "cashWallet", { value: walletOf(host), configurable: true });
  const member = prepareSeat(game, table, session, buyIn, opts.pos);
  if (!member) return null;
  const reserved =
    !session.bot &&
    !table.mtt &&
    Number(table.roomType) !== 101 &&
    seatFundingOf(table) !== "wallet";
  if (reserved) walletOf(host).assertCashEntry(session, table);
  if (!reserved && buyIn > 0 && !walletSucceeded(debit(session, buyIn, host))) return null;
  if (reserved && buyIn > 0 && !walletOf(host).reserveCarry(session, member, table, buyIn).ok)
    return null;
  attachSeat(game, table, session, member, buyIn);
  return member;
}

export function prepareSeat(
  game: SeatFundingGame, table: SeatFundingTable, session: SeatFundingSession,
  buyIn: number, position?: unknown,
): SeatFundingMember | null {
  // A folded player can already be at another table. Keep their seat index
  // unique until this hand's result and replay have been emitted.
  const departed = table.hand?.statsPlayers?.filter((p) => p.departureSession) || [];
  if (departed.some((p) => p.uid === session.userId)) return null;
  const used = new Set([...table.members, ...departed].map((item) => item.pos));
  let pos = Number(position);
  if (game.roomPolicy(table).randomSit) {
    const free = Array.from({ length: game.maxPeople(table) }, (_, i) => i).filter(
      (i) => !used.has(i),
    );
    pos = free[Math.floor(Math.random() * free.length)];
  }
  if (!Number.isInteger(pos) || pos < 0 || pos >= game.maxPeople(table) || used.has(pos)) {
    pos = game.nextSeat(table);
    while (used.has(pos)) pos++;
  }
  if (pos >= game.maxPeople(table)) return null;
  return {
    uid: session.userId,
    name: session.name,
    icon: session.icon,
    point: buyIn,
    pos,
    state: 1,
    lastOperation: 0,
    totalBet: 0,
    streetBet: 0,
    dealer: false,
    clubId: session.clubId || 0,
    bot: session.bot === true,
    // Reopening the panel cannot restart the buy-in deadline stored on the seat.
    carryDeadline: buyIn > 0 ? 0 : Date.now() + INITIAL_CARRY_TIMEOUT_MS,
  };
}

export function attachSeat(
  game: SeatFundingGame, table: SeatFundingTable, session: SeatFundingSession,
  member: SeatFundingMember, buyIn: number,
): void {
  table.members.push(member);
  features.recordCarryIn(table, member, buyIn);
  table.observers = (table.observers || []).filter((item) => item.uid !== session.userId);
  lifecycle.syncActivity(table);
  if (buyIn > 0) {
    game.afterSit(table, member, session);
    game.queueStart(table);
  }
}

export function watch(
  game: SeatFundingGame,
  table: SeatFundingTable,
  session: SeatFundingSession,
): void {
  if (table.members.some((item) => item.uid === session.userId)) {
    lifecycle.syncActivity(table);
    return;
  }
  if (!table.observers.some((item) => item.uid === session.userId)) {
    table.observers.push({
      uid: session.userId,
      name: session.name,
      icon: session.icon,
      bot: session.bot === true,
      point: Number(session.wallet) || 0,
    });
  }
  lifecycle.syncActivity(table);
}

export function carryPanel(
  game: SeatFundingGame,
  table: SeatFundingTable,
  session: SeatFundingSession,
): SeatCarryPanel {
  const member = table.members.find((item) => item.uid === session.userId);
  const leftTime = member ? carryLeftTime(member) : 0;
  const wallet = Math.max(walletOf({ wallet: session.cashWallet }).available(session), 0);
  const carryMin = Number(table.carryMin) || game.buyIn(table, session) || 0;
  const carryMax = Math.max(wallet, carryMin);
  return {
    reason: 0,
    carryMin,
    // These fields are all consumed by the 2.0.1279 carry-in panel. Keep
    // them numeric even when a room does not configure an upper bound.
    carryDefault: carryMin,
    carryMax,
    configCarryMax: carryMax,
    carryBalance: Number(member?.point) || 0,
    accountBalance: wallet,
    leftTime,
    freezePoint: 0,
    carryInMultiple: 5,
    ...autoCarrySettings(table, member),
    isByServerSettle: leftTime > 0,
  };
}

export function onSitDown(game: SeatFundingGame, ctx: SeatFundingContext): void {
  const { table, session, body, send } = ctx;
  Object.defineProperty(session, "cashWallet", { value: walletOf(ctx), configurable: true });
  if (game.expirePendingCarry(ctx).has(session.userId)) return;
  if (!allowsHumanSeat(table, session)) {
    send(9999, { msgCode: 0, errorMsg: "当前房间仅允许一名真人玩家" });
    return;
  }
  const member = game.sit(table, session, ctx, {
    pos: body?.position ?? body?.pos,
    buyIn: 0,
  });
  if (!member) {
    return;
  }
  if (game.config.incrementalSeatUpdates)
    ctx.io.broadcast(PUSH.JOIN_ROOM, game.publicMember(member));
  else send(PUSH.JOIN_ROOM, game.publicMember(member));
  game.pushRoomSnapshot(ctx);
  send(PUSH.CARRYIN_RESULT, game.carryPanel(table, session));
  features.pushObservers(ctx);
}

export function onCarryIn(game: SeatFundingGame, ctx: SeatFundingContext): void {
  const { table, session, send } = ctx;
  if (game.expirePendingCarry(ctx).has(session.userId)) return;
  if (!table.members.some((item) => item.uid === session.userId)) {
    // A stale panel/reconnect request cannot reserve another chair after
    // timeout. Only a fresh explicit SEND_SITDOWN starts a new attempt.
    send(PUSH.USER_STANDUP_ROOM, session.userId);
    return;
  }
  send(PUSH.CARRYIN_RESULT, game.carryPanel(table, session));
}

export function onCarryScore(game: SeatFundingGame, ctx: SeatFundingContext): void {
  const { table, session, body, send } = ctx;
  if (lifecycle.isExpired(table)) return;
  game.expirePendingCarry(ctx);
  const member = table.members.find((item) => item.uid === session.userId);
  if (!member) {
    send(PUSH.CARRY_SCORE_RESULT, { uid: session.userId, state: 1, carryIn: 0, carryBalance: 0 });
    send(PUSH.USER_STANDUP_ROOM, session.userId);
    return;
  }
  // The online client sends carryIn in display units (score / 100). Room
  // configuration, wallet balances and member points are stored in score units.
  const requestedCarryIn = Number(body?.carryIn);
  const score =
    Number.isFinite(requestedCarryIn) && requestedCarryIn > 0
      ? Math.round(requestedCarryIn * 100)
      : 0;
  const amount = Number.isSafeInteger(score) ? score : 0;
  const min = Number(table.carryMin) || 0;
  if (amount <= 0 || amount < min) {
    send(PUSH.CARRY_SCORE_RESULT, {
      uid: session.userId,
      state: 1,
      carryIn: amount,
      carryBalance: Number(member.point) || 0,
    });
    return;
  }
  const wasEmpty = member.point <= 0;
  const reserved = !session.bot && seatFundingOf(table) !== "wallet";
  // Do not replace already-debited chips with a fresh reservation.
  // Finish or leave that stack through its existing ledger.
  if (reserved && member.point > 0 && !hasCarry(member)) {
    send(PUSH.CARRY_SCORE_RESULT, {
      uid: session.userId,
      state: 1,
      carryIn: 0,
      carryBalance: member.point,
    });
    send(9999, { msgCode: 0, errorMsg: "旧带入筹码请先结算离座，再重新带入" });
    return;
  }
  const paid = reserved
    ? walletOf(ctx).reserveCarry(session, member, table, amount)
    : debit(session, amount, ctx);
  if (!walletSucceeded(paid)) {
    send(PUSH.CARRY_SCORE_RESULT, {
      uid: session.userId,
      state: 1,
      carryIn: amount,
      carryBalance: Number(member.point) || 0,
    });
    return;
  }
  if (!reserved) member.point += amount;
  delete member.carryDeadline;
  member.carryLeftTime = 0;
  features.recordCarryIn(table, member, amount);
  if (wasEmpty) {
    game.afterSit(table, member, session);
    game.queueStart(table);
  }
  ctx.io.broadcast(PUSH.CARRY_SCORE_RESULT, {
    uid: session.userId,
    state: 0,
    carryIn: amount,
    carryBalance: Number(member.point) || 0,
  });
  game.pushRoomSnapshot(ctx);
  features.pushObservers(ctx);
}

export function expirePendingCarry(
  game: SeatFundingGame,
  ctx: SeatFundingTableContext,
  now: number = Date.now(),
): Set<number> {
  const { table, io } = ctx;
  const expired = table.members.filter(
    (member) =>
      !member.bot &&
      member.carryDeadline !== undefined &&
      member.carryDeadline > 0 &&
      now >= member.carryDeadline &&
      member.point === 0,
  );
  if (!expired.length) return new Set();
  const ids = new Set(expired.map((member) => member.uid));
  const sessions = new Map<number, SeatFundingSession>();
  io.forEachPlayer?.((session) => sessions.set(session.userId, session));
  if (ctx.session) sessions.set(ctx.session.userId, ctx.session);
  table.members = table.members.filter((member) => !ids.has(member.uid));
  for (const member of expired) {
    // An unfunded chair has never joined a hand: no fold, settlement or
    // wallet operation is needed. Keep the player in this room as observer.
    game.watch(
      table,
      sessions.get(member.uid) || {
        userId: member.uid,
        name: member.name,
        icon: member.icon,
        wallet: 0,
      },
    );
    io.broadcast(PUSH.USER_STANDUP_ROOM, member.uid);
  }
  game.pushRoomSnapshot(ctx);
  features.pushObservers(ctx);
  return ids;
}

export function onStandUp(game: SeatDepartureGame, ctx: SeatDepartureContext): void {
  const { table, session } = ctx;
  const member = table.members.find((item) => item.uid === session.userId);
  if (!member) {
    return;
  }
  if (
    game.isUnsettledParticipant(table, session.userId) ||
    game.holdSeatUntilRoundEnd(table, member)
  ) {
    member.standAfterRound = true;
    ctx.send(PUSH.NEXT_ROUND_STANDUP_RES, true);
    return;
  }
  if (!(member.carryDeadline! > 0 && member.point === 0)) {
    game.abandonIfPlaying(ctx, member);
    features.recordCarryOut(table, member, member.point);
    if (hasCarry(member))
      walletOf(ctx).releaseCarry(session, member, member.point, Boolean(table.hand));
    else credit(session, member.point || 0, ctx);
  }
  table.members = table.members.filter((item) => item.uid !== session.userId);
  game.watch(table, session);
  ctx.io.broadcast(PUSH.USER_STANDUP_ROOM, session.userId);
  game.pushRoomSnapshot(ctx);
  features.pushObservers(ctx);
}

export function isUnsettledParticipant(
  table: SeatDepartureTable,
  uid: number | undefined,
): boolean {
  const hand = table.hand;
  if (!hand || hand.settled) return false;
  const players: readonly SeatHandParticipant[] =
    hand.statsPlayers ||
    hand.participants ||
    hand.players ||
    table.members.filter((m) => m.hole?.length);
  return players.some((p) => Number(p.uid ?? p.member?.uid) === Number(uid));
}

export function canExitRoom(table: SeatDepartureTable, session: SeatDepartureSession): boolean {
  // Tournament disconnect/spectating follows match's existing seat policy.
  if (table.mtt || Number(table.roomType) === 101) return true;
  // Explicit room exit is available after standing, including for players
  // who folded but still own a chair. Disconnect/replacement cleanup still
  // uses onLeave and must retain its existing settlement responsibility.
  return !table.members.some((member) => Number(member.uid) === Number(session.userId));
}

export function onCarryOut(
  game: SeatDepartureGame,
  ctx: SeatDepartureContext,
): boolean | Promise<boolean> {
  const { table, session, body } = ctx;
  const member = table.members.find((p) => p.uid === session.userId);
  const amount = body!.carryOutAmount;
  if (
    table.hand ||
    table.partialCarryOut ||
    !member ||
    member.carryDeadline ||
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    amount > member.point - table.carryMin!
  ) {
    ctx.send(PUSH.CARRY_OUT_RES, { status: 0, point: member?.point || 0 });
    return true;
  }
  const reserved = hasCarry(member);
  if (reserved) walletOf(ctx).releaseCarry(session, member, amount);
  else member.point -= amount;
  table.partialCarryOut = { member, session, amount, reserved, credited: false, persisted: false };
  return game.flushPartialCarryOut(ctx)!.then(() => true);
}

export function onLeave(game: SeatDepartureGame, ctx: SeatDepartureContext): number {
  const table = ctx.table;
  const uid = ctx.session.userId;
  if (table.mtt) {
    table.observers = table.observers.filter((p) => p.uid !== uid);
    // Offline competition players keep their seat/chips and use action timeouts.
    return 0;
  }
  const member = table.members.find((item) => item.uid === uid);
  const person = member || (table.observers || []).find((item) => item.uid === uid);
  const completedBeforeLeave = table.roomFeatures?.totalHands || 0;
  if (!member) {
    table.observers = (table.observers || []).filter((item) => item.uid !== uid);
    lifecycle.noteDeparture(table, person, completedBeforeLeave);
    ctx.io.broadcast(PUSH.USER_LEVEL_ROOM, { roomId: table.roomId, uid, type: 1 });
    features.pushObservers(ctx);
    return 0;
  }
  if (game.holdSeatUntilRoundEnd(table, member)) {
    member.pendingDeparture = true;
    member.departureSession = ctx.session;
    member.standAfterRound = true;
    table.observers = table.observers.filter((item) => item.uid !== uid);
    lifecycle.noteDeparture(table, member, completedBeforeLeave);
    ctx.io.broadcast(PUSH.USER_LEVEL_ROOM, { roomId: table.roomId, uid, type: 1 });
    features.pushObservers(ctx);
    return 0;
  }
  if (!(member.carryDeadline! > 0 && member.point === 0)) game.abandonIfPlaying(ctx, member);
  const cash = member.point || 0;
  const reserved = hasCarry(member);
  features.recordCarryOut(table, member, cash);
  if (reserved) walletOf(ctx).releaseCarry(ctx.session, member, member.point, Boolean(table.hand));
  table.members = table.members.filter((item) => item.uid !== uid);
  table.observers = (table.observers || []).filter((item) => item.uid !== uid);
  lifecycle.noteDeparture(table, person, completedBeforeLeave);
  ctx.io.broadcast(PUSH.USER_STANDUP_ROOM, uid);
  ctx.io.broadcast(PUSH.USER_LEVEL_ROOM, { roomId: table.roomId, uid, type: 1 });
  game.pushRoomSnapshot(ctx);
  features.pushObservers(ctx);
  return reserved ? 0 : cash;
}

export function roomInfo(game: SeatProtocolGame, table: SeatProtocolTable): SeatRoomInfo {
  return {
    roomId: table.roomId,
    roomType: table.roomType,
    currentInning: table.currentInning,
    gameTime: lifecycle.ROOM_LIFETIME_SECONDS,
    leftTime: lifecycle.remainingSeconds(table),
    maxPeople: game.maxPeople(table),
    roomState: table.phase === "playing" ? 2 : 1,
    memberList: memberListSeats(table.members, game.maxPeople(table)),
    OBmemberList: features.observerList(table),
    roomStart: game.seated(table).length >= game.minPeople(table),
    memberNum: table.members.length,
    ...game.extraRoomInfo(table),
    ...(table.mtt ? { isMtt: true, mttId: table.mtt.id, gameTime: 99999, leftTime: 99999 } : {}),
  };
}

export function onLoginRoom(game: SeatProtocolGame, ctx: SeatProtocolContext): void {
  lifecycle.syncActivity(ctx.table);
  game.expirePendingCarry(ctx);
  ctx.send(PUSH.ROOM_INFO, game.roomInfo(ctx.table));
  features.handleRoomFeature(ctx, SEND.SEND_GAME_RANKING_REQ);
  game.onPlayingSnapshot(ctx);
  // Niuniu's native snapshot already includes 2225, even for observers.
  if (Number(ctx.table.roomType) !== 24 && Number(ctx.table.roomType) !== 101 &&
      ctx.table.members.some((m) => m.uid === ctx.session.userId && m.standAfterRound))
    ctx.send(PUSH.NEXT_ROUND_STANDUP_RES, true);
}

export function pushRoomSnapshot(game: SeatProtocolGame, ctx: SeatProtocolTableContext): void {
  // Robot traffic already sends JOIN/CARRY/STAND. Skip both ROOM_INFO and
  // its per-player recovery snapshots: 3260 also resets live client UI.
  if (ctx.incrementalSeatUpdates || game.config.incrementalSeatUpdates) return;
  ctx.io.broadcast(PUSH.ROOM_INFO, game.roomInfo(ctx.table));
  // ROOM_INFO clears the client's current hand. Restore per-player state
  // after a seat/member update without broadcasting anyone's private cards.
  if (!ctx.table.hand || !ctx.io.send) return;
  ctx.io.forEachPlayer?.((session: SeatProtocolSession) =>
    game.onPlayingSnapshot({
      ...ctx,
      session,
      send: (id: number, payload) => ctx.io.send!(session.ws, id, payload),
    }),
  );
}

export function onMessage(
  game: SeatProtocolGame,
  ctx: SeatProtocolContext,
  msgid: number,
  payload: unknown,
): boolean | Promise<boolean> {
  // Match owns competition seats and chips; no cash-table funding/standing.
  if (
    ctx.table.mtt &&
    [
      SEND.SEND_SITDOWN,
      SEND.SEND_CARRYIN,
      SEND.SEND_CARRY_SCORE,
      SEND.SEND_STANDUP,
      SEND.CARRY_OUT_REQ,
      SEND.SEND_NEXT_ROUND_STANDUP,
    ].includes(msgid)
  )
    return true;
  if (features.handleRoomFeature(ctx, msgid, payload)) return true;
  // Preserve the decoded payload for existing game hooks. This assertion is
  // only the legacy message boundary; individual raw fields remain unknown.
  ctx.body = (payload || {}) as SeatProtocolRequest;
  if (msgid === SEND.CARRYIN_SWITCH_REQ) {
    switchAutoCarry(ctx);
    return true;
  }
  if (msgid === SEND.CARRY_OUT_REQ) return game.onCarryOut(ctx);
  if (msgid === SEND.SEND_NEXT_ROUND_STANDUP) {
    const member = ctx.table.members.find((item) => item.uid === ctx.session.userId);
    if (member) {
      member.standAfterRound = !member.standAfterRound;
      ctx.send(PUSH.NEXT_ROUND_STANDUP_RES, member.standAfterRound);
      if (
        member.standAfterRound &&
        !game.isUnsettledParticipant(ctx.table, member.uid) &&
        !game.holdSeatUntilRoundEnd(ctx.table, member)
      )
        game.onStandUp(ctx);
    }
    return true;
  }
  if (msgid === SEND.SEND_SITDOWN) {
    game.onSitDown(ctx);
    return true;
  }
  if (msgid === SEND.SEND_CARRYIN) {
    game.onCarryIn(ctx);
    return true;
  }
  if (msgid === SEND.SEND_CARRY_SCORE) {
    game.onCarryScore(ctx);
    return true;
  }
  if (msgid === SEND.SEND_STANDUP) {
    game.onStandUp(ctx);
    return true;
  }
  return false;
}

export function queueStart(game: SeatTickGame, table: SeatTickTable): void {
  if (
    table.standby ||
    table.admissionTask ||
    table.roundAdmission ||
    table.partialCarryOut ||
    lifecycle.isExpired(table)
  )
    return;
  if (!lifecycle.syncActivity(table)) return;
  // Refuse to count bots toward start when robots are off.
  const botsOn = seatRobotsEnabled(table);
  const ready = game.seated(table).filter((item) => botsOn || !item.bot);
  const hasHuman = ready.some((item) => !item.bot);
  // Humans unlimited: do not gate on humanCount. All-bot OK when bots on;
  // when bots off require a human (except MTT 101).
  const humanOk = botsOn || Number(table.roomType) === 101 || hasHuman;
  if (table.phase === "idle" && humanOk && ready.length >= game.minPeople(table)) {
    table.phase = "starting";
    table.startAt = Math.max(table.startAt, Date.now() + (game.config.startDelayMs || 3000));
  }
}

export function tick(game: SeatTickGame, ctx: SeatTickContext): GameTask {
  const table = ctx.table;
  for (const member of table.members) if (hasCarry(member)) walletOf(ctx).renewCarry(member);
  if (table.mtt) {
    if (table.mtt.finished || table.mtt.paused || table.mtt.closed) return;
    const now = Date.now();
    if (table.phase === "playing") return game.playTick(ctx, now);
    else if (
      !table.mtt.clock?.pauseRequested &&
      table.mtt.clock?.waitingIndex == null &&
      game.seated(table).length >= game.minPeople(table) &&
      now >= table.startAt
    )
      return game.startRound(ctx);
    return;
  }
  if (table.admissionTask || table.roundAdmission || table.partialCarryOut) return;
  const now = Date.now();
  game.expirePendingCarry(ctx, now);
  if (lifecycle.isExpired(table, now)) {
    if (!table.closing && table.phase === "playing") return game.playTick(ctx, now);
    return;
  }
  if (table.standby) return;
  if (!lifecycle.syncActivity(table, now)) return;
  clearBotsWhenDisabled(game, ctx);
  markBotsVacateAfterHand(table);
  robot.tickRoom(game, ctx, now);
  if (game.seated(table).length < game.minPeople(table) && table.phase === "starting")
    table.phase = "idle";
  game.queueStart(table);
  if (table.phase === "starting" && now >= table.startAt) {
    // Blackjack can re-enter this tick immediately after settlement.
    // Let the dedicated transfer transaction finish before dealing again.
    if (ctx.deferReleaseStart || table.members.some((m) => m.quickChangePending)) return;
    clearBotsWhenDisabled(game, ctx);
    // mode=off: wait until bots have stood; do not start a bot-mixed hand.
    if (!seatRobotsEnabled(table) && table.members.some((member) => member.bot)) return;
    // Humans ≥ 3: bots leave via afterRound(standAfterRound). Do not block start
    // here — 3+ humans are enough to begin the next hand.
    if (game.seated(table).length < game.minPeople(table)) {
      table.phase = "idle";
      return;
    }
    // Rotate spectator wire coordinates only between hands, after the
    // settlement delay. Incremental bot joins must not reset a live scene.
    ctx.io.prepareRoundSeats?.(game.roomInfo(table));
    return game.startRound(ctx);
  }
  if (table.phase === "playing") {
    return game.playTick(ctx, now);
  }
}

export function seated(table: SeatFundingTable): SeatFundingMember[] {
  return table.members.filter((item) => item.point > 0 && !item.pendingDeparture);
}

export function nextSeat(
  game: Pick<SeatFundingGame, "maxPeople">,
  table: SeatFundingTable,
): number {
  const used = new Set(table.members.map((item) => item.pos));
  let pos = 0;
  while (used.has(pos) && pos < game.maxPeople(table)) {
    pos += 1;
  }
  return pos;
}

export function shouldStandAfterRound(
  table: SeatFundingTable,
  member: Pick<SeatFundingMember, "point">,
): boolean {
  return member.point <= 0 || member.point < Math.max(0, Number(table.carryMin) || 0);
}

export function createTable(
  game: SeatConfigGame,
  base: SeatBaseTable,
  roomRow: SeatRoomRow,
): SeatCreatedTable {
  const table = lifecycle.initializeLifetime({
    ...base,
    createdAt: Date.now(),
    members: [],
    observers: [],
    currentInning: 0,
    roomState: 0,
    phase: "idle",
    startAt: 0,
    hand: null,
    dealerPos: 0,
    carryMin: Math.max(0, Number(roomRow?.carry_min ?? game.config.defaultCarryMin) || 0),
    ...game.extraTableFields(roomRow),
  });
  features.initializeRoomStats(table);
  lifecycle.syncActivity(table);
  return table;
}

export function roomPolicy(table: SeatConfigTable): SeatCapacityPolicy {
  return table?.roomRules || {};
}

export function maxPeople(game: SeatConfigGame, table: SeatConfigTable): number {
  return game.roomPolicy(table).maxPeople || game.config.maxPeople || 9;
}

export function minPeople(game: SeatConfigGame, table: SeatConfigTable): number {
  return game.roomPolicy(table).gameStartNum || game.config.minPeople || 2;
}

export function defaultBuyIn(table: SeatConfigTable): number {
  return Math.max(1, Number(table.carryMin) || 0);
}

export function buyIn(
  game: SeatConfigGame,
  table: SeatConfigTable,
  session: Pick<SeatCashSession, "wallet">,
): number {
  return Math.min(Math.max(Number(session.wallet) || 0, 0), game.defaultBuyIn(table));
}
