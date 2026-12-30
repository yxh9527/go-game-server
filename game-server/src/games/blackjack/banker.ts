import { roomFee } from "../../core/seat/room-fee";
import type {
  BlackjackTable,
  BlackjackMember,
  BlackjackSession,
  BlackjackIO,
  BlackjackSettlement,
  BlackjackBankerResult,
  CasinoBankerType,
  CasinoBankerEntry,
  CasinoBankerState,
  CasinoRefund,
  CasinoContext,
  CasinoPlayerContext,
  CasinoBankerRequest,
  CasinoBankerList,
  CasinoWalletFacade,
} from "./types";
import type { GameSend } from "../../core/game-types";
import type { WalletOutcome } from "../../wallet/types";
import * as walletModule from "../../wallet/index";
import * as features from "../../core/room/features";
import * as lifecycle from "../../core/room/lifecycle";
import { userInfoOf } from "../../core/room/member";

const { debit, credit, walletOf, walletSucceeded, walletBalance }: CasinoWalletFacade =
  walletModule;

// Authority: original LiveBlackJack layout/scripts/banker/readMe TextAsset.
export const REQUEST = { APPLY: 4509, CANCEL: 4510, CHANGE: 4511 };
const state = (table: BlackjackTable): CasinoBankerState =>
  (table.casinoBankers ||= { entries: [], history: [[], []], sequence: 0, preparedInning: 0 });
const validType = (type: unknown): type is CasinoBankerType => type === 1 || type === 2;
const legalAmount = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 10000 && n <= 100000000 && n % 100 === 0;
const legalPair = (
  body: CasinoBankerRequest,
): body is CasinoBankerRequest & { amount: number; maxWinLoseAmount: number } =>
  legalAmount(body.amount) &&
  legalAmount(body.maxWinLoseAmount) &&
  body.maxWinLoseAmount <= body.amount;
const legalCount = (n: unknown): n is number => typeof n === "number" && [10, 20, 30].includes(n);
const find = (table: BlackjackTable, uid: number | undefined, type: unknown) =>
  state(table).entries.find((e) => e.uid === uid && e.bankerType === type);
export const isActive = (table: BlackjackTable, uid: number | undefined): boolean =>
  table.playMode === 1 && state(table).entries.some((e) => e.uid === Number(uid) && e.onBanker);
const cap = (e: CasinoBankerEntry): number => Math.max(0, Math.min(e.amount, e.maxWinLoseAmount));
const average = (table: BlackjackTable, type: CasinoBankerType): number => {
  const a = state(table).history[type - 1];
  return a.length ? Math.floor(a.reduce((n, x) => n + x, 0) / a.length) : 10000000;
};
function tip(io: BlackjackIO, uid: number | undefined, msgCode: number, text: string): void {
  io.sendUser?.(uid!, 9999, { msgCode, errorMsg: text });
}
function balance(ctx: CasinoContext, session: BlackjackSession): void {
  const m = ctx.table.members.find((m) => m.uid === session.userId);
  ctx.io.sendUser?.(session.userId!, 9212, session.wallet! + (m?.point || 0));
}
export function list(table: BlackjackTable, totals?: readonly number[]): CasinoBankerList {
  const data: CasinoBankerList = {
    normalBankerDataList: [],
    specialBankerDataList: [],
    normalMaxWinLoseAvg: 0,
    specialMaxWinLoseAvg: 0,
    normalTotalBet: 0,
    specialTotalBet: 0,
  };
  for (const [type, prefix] of [
    [1, "normal"],
    [2, "special"],
  ] as const) {
    data[`${prefix}BankerDataList`] = state(table)
      .entries.filter((e) => e.bankerType === type && !e.removed)
      .sort(
        (a, b) =>
          Number(b.onBanker) - Number(a.onBanker) ||
          (b.proportion || 0) - (a.proportion || 0) ||
          a.order - b.order,
      )
      // The bundled readMe says no uid, but the actual findSelf consumer
      // requires uid. Running client behavior takes precedence over that note.
      .map((e) => ({
        uid: e.uid,
        name: e.name,
        icon: userInfoOf(e).icon,
        amount: e.amount,
        maxWinLoseAmount: e.maxWinLoseAmount,
        bankerCount: e.bankerCount,
        totalBankerCount: e.totalBankerCount,
        totalWinLoseAmount: e.totalWinLoseAmount,
        onBanker: e.onBanker,
        proportion: e.onBanker ? e.proportion || 0 : 0,
      }));
    data[`${prefix}MaxWinLoseAvg`] = average(table, type);
    data[`${prefix}TotalBet`] = totals?.[type - 1] || 0;
  }
  return data;
}
export function push(ctx: CasinoContext, send: GameSend | null = null): void {
  if (ctx.table.playMode !== 1) return;
  (send || ((id, body) => ctx.io.broadcast(id, body)))(4561, list(ctx.table));
}
export function bind(table: BlackjackTable, session: BlackjackSession): void {
  if (table.playMode !== 1) return;
  for (const e of state(table).entries.filter((e) => e.uid === session.userId)) {
    e.session = session;
    // A real re-entry cancels disconnect retirement, but never an explicit down request.
    if (e.disconnected) {
      e.disconnected = false;
      if (e.disconnectCancel) e.pendingCancel = false;
      delete e.disconnectCancel;
    }
  }
}
export function request(
  ctx: CasinoPlayerContext,
  id: number,
  body: CasinoBankerRequest = {},
): boolean {
  if (!Object.values(REQUEST).includes(id)) return false;
  if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
  const { table, session } = ctx,
    uid = session.userId!;
  if (table.playMode !== 1 || session.bot) {
    tip(ctx.io, uid, 0, "当前玩法不支持上庄");
    return true;
  }
  if (walletOf(ctx).lotteryFor?.(table) && !walletOf(ctx).bankerNetEnabledFor?.(table)) {
    ctx.send(id + 49, { code: 1, msg: "当前未启用真人上庄资金接口" });
    return true;
  }
  const s = state(table),
    e = find(table, uid, body.bankerType);
  const reply = (code: number, msg: string): void => ctx.send(id + 49, { code, msg });
  if (!validType(body.bankerType)) {
    reply(id === REQUEST.CHANGE ? 3 : 1, "上庄区域错误");
    return true;
  }
  if (s.task || s.refunds?.length || table.closing || lifecycle.isExpired(table)) {
    reply(id === REQUEST.APPLY ? 8 : 1, "房间资金处理中，请稍后重试");
    return true;
  }
  if (id === REQUEST.APPLY) {
    if (e) reply(2, "已在上庄列表中");
    else if (isActive(table, uid)) reply(7, "当前正在上庄中，无法再次申请");
    else if (s.entries.filter((e) => e.bankerType === body.bankerType).length >= 10)
      reply(1, "当前区域庄家已满，请稍后再试");
    else if (!legalPair(body) || !legalCount(body.bankerCount ?? 10))
      reply(3, "上庄金额错误 / 上庄次数设置错误");
    else if (walletOf(ctx).available(session) < body.amount) reply(4, "余额不足，无法上庄");
    else {
      const profile = userInfoOf({ uid, name: session.name, icon: session.icon });
      s.entries.push({
        uid,
        name: profile.name,
        icon: profile.icon,
        session,
        bankerType: body.bankerType,
        amount: body.amount,
        maxWinLoseAmount: body.maxWinLoseAmount,
        bankerCount: Number(body.bankerCount ?? 10),
        totalBankerCount: 0,
        totalWinLoseAmount: 0,
        onBanker: false,
        proportion: 0,
        order: ++s.sequence,
      });
      s.preparedInning = 0;
      reply(0, "申请成功，下一局游戏开始时上庄");
      push(ctx);
    }
  } else if (id === REQUEST.CANCEL) {
    if (!e) reply(1, "不在上庄列表中");
    else if (e.pendingCancel) reply(4, "已经申请下庄");
    else if (e.onBanker) {
      e.pendingCancel = true;
      reply(2, "申请成功，下一局游戏开始时下庄");
    } else {
      s.entries = s.entries.filter((x) => x !== e);
      reply(3, "申请成功");
      push(ctx);
    }
  } else {
    const hasAmount = body.amount !== undefined || body.maxWinLoseAmount !== undefined;
    if (!e) reply(1, "不在上庄列表中");
    else if (e.pendingCancel) reply(7, "已申请下庄");
    else if (body.bankerCount !== undefined && !legalCount(body.bankerCount))
      reply(2, "上庄次数设置错误");
    else if ((hasAmount && !legalPair(body)) || (!hasAmount && body.bankerCount === undefined))
      reply(3, "上庄金额错误");
    else if (
      hasAmount &&
      walletOf(ctx).available(session) < Number(body.amount) - (e.onBanker ? e.amount : 0)
    )
      reply(4, "余额不足，调整失败");
    else {
      const target = e.onBanker ? (e.pendingChange ||= {}) : e;
      s.preparedInning = 0;
      if (body.bankerCount !== undefined && legalCount(body.bankerCount)) {
        target.bankerCount = body.bankerCount;
        reply(
          e.onBanker ? 6 : 5,
          e.onBanker ? "庄家上庄次数调整完成，将在下一局开始生效" : "上庄次数调整成功",
        );
      }
      if (hasAmount && legalPair(body)) {
        target.amount = body.amount;
        target.maxWinLoseAmount = body.maxWinLoseAmount;
        reply(
          e.onBanker ? 6 : 5,
          e.onBanker ? "庄家金额调整完成，将在下一局开始生效" : "上庄金额调整成功",
        );
      }
    }
  }
  return true;
}
function enqueueRefund(
  table: BlackjackTable,
  entry: CasinoBankerEntry,
  amount: number,
  purpose: CasinoRefund["purpose"],
  member: BlackjackMember | null = null,
): void {
  if (amount < 0 || !Number.isSafeInteger(amount)) throw new Error("Invalid banker refund");
  const pending = (state(table).refunds ||= []);
  pending.push({ entry, session: entry.session, amount, purpose, member, credited: false });
}
async function refunds(ctx: CasinoContext): Promise<void> {
  const s = state(ctx.table);
  for (const r of [...(s.refunds || [])]) {
    if (!r.credited) {
      const wallet = walletOf(ctx);
      const result =
        wallet.lotteryFor?.(ctx.table) && !r.member
          ? (wallet.releaseCarry(r.session, r.entry.collateralMember, r.amount), { ok: true })
          : await credit(r.session, r.amount, ctx, { operation: r });
      if (result && result.ok === false) {
        if (r.purpose === "reduce" && !r.failureNotified) {
          tip(ctx.io, r.entry.uid, 100114, "余额不足，带出失败");
          r.failureNotified = true;
        }
        throw new Error("Banker cash-out rejected");
      }
      r.credited = true;
    }
    await walletOf(ctx).persist!(r.session);
    s.refunds!.splice(s.refunds!.indexOf(r), 1);
    balance(ctx, r.session);
    if (r.amount > 0)
      ctx.io.sendUser?.(r.entry.uid, 3680, {
        uid: r.entry.uid,
        status: 1,
        carryOutAmount: r.amount,
        point: r.entry.amount,
      });
    if (!r.member)
      features.recordCarryOut(
        ctx.table,
        { uid: r.entry.uid, name: r.entry.name, icon: r.entry.icon },
        r.amount,
      );
    if (r.member) {
      features.recordCarryOut(ctx.table, r.member, r.amount);
      ctx.table.members = ctx.table.members.filter((m) => m !== r.member);
      if (!ctx.table.observers!.some((m) => m.uid === r.entry.uid) && !r.entry.disconnected)
        ctx.table.observers!.push({
          uid: r.entry.uid,
          name: r.entry.name,
          icon: r.entry.icon,
          point: r.session.wallet,
          bot: false,
        });
      ctx.io.broadcast(3436, r.entry.uid);
    }
    if (r.purpose === "down") {
      s.entries = s.entries.filter((e) => e !== r.entry);
      if (!s.entries.some((e) => e.uid === r.entry.uid)) s.collaterals?.delete(r.entry.uid);
    }
  }
}
// All transfers have resident ledgers. Retrying persist never repeats credit/debit.
async function persistFunding(ctx: CasinoContext): Promise<void> {
  const s = state(ctx.table);
  for (const e of s.entries)
    if (e.dirty) {
      await walletOf(ctx).persist!(e.session);
      e.dirty = false;
      balance(ctx, e.session);
      if ((e.carryIn ?? 0) > 0)
        ctx.io.sendUser?.(e.uid, 3230, {
          uid: e.uid,
          state: 0,
          carryIn: e.carryIn,
          carryBalance: e.amount,
        });
      e.carryIn = 0;
    }
}
function fund(ctx: CasinoContext, e: CasinoBankerEntry, amount: number): boolean {
  const wallet = walletOf(ctx),
    s = state(ctx.table);
  let result: WalletOutcome;
  if (wallet.lotteryFor?.(ctx.table)) {
    s.collaterals ||= new Map();
    const member = s.collaterals.get(e.uid) || { uid: e.uid, point: 0, bot: false };
    s.collaterals.set(e.uid, member);
    e.collateralMember = member;
    result = wallet.reserveCarry(e.session, member, ctx.table, amount);
  } else result = debit(e.session, amount, ctx);
  if (!walletSucceeded(result)) {
    const balanceValue = walletBalance(result);
    if (balanceValue !== undefined && Number.isSafeInteger(balanceValue) && balanceValue >= 0)
      e.session.wallet = balanceValue;
    balance(ctx, e.session);
    return false;
  }
  e.dirty = true;
  e.carryIn = (e.carryIn || 0) + amount;
  return true;
}
async function boundary(ctx: CasinoContext): Promise<void> {
  const { table } = ctx,
    s = state(table);
  await refunds(ctx);
  await persistFunding(ctx);
  for (const e of [...s.entries]) {
    if (e.removed) continue;
    if (e.onBanker && e.pendingChange?.bankerCount !== undefined) {
      e.bankerCount = e.pendingChange.bankerCount;
      delete e.pendingChange.bankerCount;
    }
    if (
      e.pendingCancel ||
      (e.onBanker && (e.amount <= 1000 || e.totalBankerCount >= e.bankerCount))
    ) {
      if (!e.onBanker) {
        s.entries = s.entries.filter((x) => x !== e);
        continue;
      }
      if (!e.pendingCancel)
        tip(
          ctx.io,
          e.uid,
          e.amount <= 1000 ? 100110 : 100111,
          e.amount <= 1000
            ? "您的上庄金额已不足，将自动下庄"
            : "您已经连续上庄" + e.totalBankerCount + "次，将自动下庄",
        );
      const amount = e.amount;
      e.amount = 0;
      e.removed = true;
      e.onBanker = false;
      enqueueRefund(table, e, amount, "down");
      continue;
    }
    if (!e.onBanker) {
      // The previous hand has finished. Return only real seat escrow before
      // withdrawing banker capital; account money is never copied to escrow.
      const member = table.members.find((m) => m.uid === e.uid);
      if (member) {
        const amount = member.point;
        member.point = 0;
        enqueueRefund(table, e, amount, "seat", member);
        await refunds(ctx);
      }
      if (!fund(ctx, e, e.amount)) {
        tip(ctx.io, e.uid, 990101, "金币不足，无法申请上庄");
        s.entries = s.entries.filter((x) => x !== e);
        continue;
      }
      e.onBanker = true;
      features.recordCarryIn(table, { uid: e.uid, name: e.name, icon: e.icon }, e.amount);
    } else if (e.pendingChange) {
      const change = e.pendingChange;
      delete e.pendingChange;
      if (change.bankerCount !== undefined) e.bankerCount = change.bankerCount;
      if (change.amount !== undefined) {
        const delta = change.amount - e.amount;
        if (delta > 0 && !fund(ctx, e, delta)) tip(ctx.io, e.uid, 100113, "余额不足，带入失败");
        else {
          e.amount = change.amount;
          e.maxWinLoseAmount = change.maxWinLoseAmount!;
          if (delta < 0) enqueueRefund(table, e, -delta, "reduce");
          if (delta > 0)
            features.recordCarryIn(table, { uid: e.uid, name: e.name, icon: e.icon }, delta);
          if (delta === 0) tip(ctx.io, e.uid, 100115, "上庄金额调整成功");
        }
      }
    }
  }
  await refunds(ctx);
  await persistFunding(ctx);
  s.preparedInning = table.currentInning + 1;
  push(ctx);
  features.pushObservers(ctx);
}
export function flush(ctx: CasinoContext): Promise<void> | void {
  const { table } = ctx;
  if (table.playMode !== 1 || !table.casinoBankers) return;
  const s = state(table);
  if (s.task) return s.task;
  if (!s.entries.length && !s.refunds?.length) {
    s.preparedInning = table.currentInning + 1;
    return;
  }
  const atBoundary =
    !table.hand &&
    table.phase === "starting" &&
    table.startAt! <= Date.now() &&
    !lifecycle.isExpired(table) &&
    s.preparedInning !== table.currentInning + 1;
  const canRetire =
    !table.hand && s.entries.some((e) => e.pendingCancel || lifecycle.isExpired(table));
  if (!atBoundary && !canRetire && !s.refunds?.length && !s.entries.some((e) => e.dirty)) return;
  const task = (async () => {
    if (lifecycle.isExpired(table)) for (const e of s.entries) e.pendingCancel = true;
    if (atBoundary || canRetire) await boundary(ctx);
    else {
      await refunds(ctx);
      await persistFunding(ctx);
    }
  })();
  s.task = task;
  const clear = () => {
    if (s.task === task) delete s.task;
  };
  task.then(clear, (error: unknown) => {
    clear();
    ctx.runtime?.log?.error(
      "banker wallet persistence failed; will retry",
      error instanceof Error ? error.message : String(error),
    );
  });
  return task;
}
export function leave(ctx: CasinoPlayerContext): void {
  if (ctx.table.playMode !== 1) return;
  const s = state(ctx.table);
  for (const e of [...s.entries].filter((e) => e.uid === ctx.session.userId)) {
    if (e.onBanker) {
      if (!e.pendingCancel) {
        e.pendingCancel = true;
        e.disconnectCancel = true;
      }
      e.disconnected = true;
    } else s.entries = s.entries.filter((x) => x !== e);
  }
  push(ctx);
}
export function freeze(table: BlackjackTable): void {
  if (table.playMode !== 1) return;
  table.hand!.bankers = state(table)
    .entries.filter((e) => e.onBanker && !e.removed)
    .map((entry) => ({
      entry,
      uid: entry.uid,
      bankerType: entry.bankerType,
      cap: cap(entry),
      proportion: 0,
      score: 0,
    }));
}
export function registerFinance(io: BlackjackIO, table: BlackjackTable): void {
  const wallet = walletOf(io);
  if (!wallet.lotteryFor?.(table)) return;
  const byUid = new Map<
    number,
    { session: BlackjackSession; member?: CasinoBankerEntry["collateralMember"]; cap: number }
  >();
  for (const b of table.hand?.bankers || []) {
    const value = byUid.get(b.uid) || {
      session: b.entry.session,
      member: b.entry.collateralMember,
      cap: 0,
    };
    value.cap += b.cap;
    byUid.set(b.uid, value);
  }
  // A configured Lottery adapter owns these methods and a live round here.
  for (const value of byUid.values())
    wallet.registerBanker!(table, table.hand!, value.session, value.member, value.cap);
}
export function ready(table: BlackjackTable): boolean {
  return (
    table.playMode !== 1 ||
    !table.casinoBankers ||
    (!state(table).task &&
      !state(table).refunds?.length &&
      state(table).preparedInning === table.currentInning + 1)
  );
}
export function lock(io: BlackjackIO, table: BlackjackTable): void {
  const h = table.hand!;
  if (!h.bankers) return;
  // Reserve every allowed split/double outcome before any cards are revealed.
  // A player banker can never lose more than the frozen per-hand cap; the
  // system dealer retains the uncovered risk and all rounding remainder.
  const main = h.players.reduce((n, p) => n + p.mainBet, 0);
  let follow = 0,
    special = 0,
    sideExposure = 0;
  for (const { seats } of h.sideWagers?.values() || [])
    for (const wager of seats.values()) {
      follow += wager.ante;
      special += wager.pair + wager.notPair;
      sideExposure += wager.pair * 25 + wager.notPair;
    }
  h.bankerTotals = [main + follow, special];
  h.bankerExposure = [main * 6 + follow * 2, main + sideExposure];
  for (const type of [1, 2]) {
    const group = h.bankers.filter((b) => b.bankerType === type);
    const denominator = Math.max(
      h.bankerExposure[type - 1],
      group.reduce((n, b) => n + b.cap, 0),
    );
    for (const b of group) {
      b.denominator = denominator;
      b.proportion = denominator ? (b.cap / denominator) * 100 : 0;
      b.entry.proportion = Math.floor(b.proportion * 100) / 100;
    }
  }
  io.broadcast(4561, list(table, h.bankerTotals));
}
/** Banker net shares for current known liability; does not mutate table state. */
export function previewTransfers(
  table: BlackjackTable,
  results: readonly Pick<BlackjackSettlement, "gameScore">[],
  sideNets?: { anteProfit: number; specialProfit: number },
): Map<
  number,
  { session: BlackjackSession; member?: CasinoBankerEntry["collateralMember"]; score: number; cap: number }
> {
  const h = table.hand;
  const byUid = new Map<
    number,
    { session: BlackjackSession; member?: CasinoBankerEntry["collateralMember"]; score: number; cap: number }
  >();
  if (!h?.bankers?.length) return byUid;
  let anteSide = sideNets?.anteProfit || 0;
  let specialSide = sideNets?.specialProfit || 0;
  if (!sideNets) {
    for (const { seats } of h.sideWagers?.values() || [])
      for (const wager of seats.values()) {
        anteSide += wager.anteProfit || 0;
        specialSide += (wager.pairProfit || 0) + (wager.notPairProfit || 0);
      }
  }
  const nets = [
    -results.reduce((n, r) => n + r.gameScore, 0) - anteSide,
    -h.players.reduce((n, p) => n + p.insuranceProfit, 0) - specialSide,
  ];
  for (const b of h.bankers) {
    const net = nets[b.bankerType - 1]!;
    const score = b.denominator
      ? Number((BigInt(net) * BigInt(b.cap)) / BigInt(b.denominator))
      : 0;
    const value = byUid.get(b.uid) || {
      session: b.entry.session,
      member: b.entry.collateralMember,
      score: 0,
      cap: 0,
    };
    value.score += score;
    value.cap += b.cap;
    byUid.set(b.uid, value);
  }
  for (const value of byUid.values()) value.score -= roomFee(value.score);
  return byUid;
}

export function settle(
  table: BlackjackTable,
  results: readonly Pick<BlackjackSettlement, "gameScore">[],
): BlackjackBankerResult[] {
  const h = table.hand!;
  if (!h.bankers || h.bankerSettled) return [];
  h.bankerSettled = true;
  const nets = [
    -results.reduce((n, r) => n + r.gameScore, 0),
    -h.players.reduce((n, p) => n + p.insuranceProfit, 0),
  ];
  h.bankerTotals![1] += h.players.reduce((n, p) => n + p.insuranceAmount, 0);
  for (const { seats } of h.sideWagers?.values() || [])
    for (const wager of seats.values()) {
      nets[0] -= wager.anteProfit || 0;
      nets[1] -= (wager.pairProfit || 0) + (wager.notPairProfit || 0);
    }
  const byUid = new Map<number, BlackjackBankerResult>();
  for (const b of h.bankers) {
    const net = nets[b.bankerType - 1];
    b.score = b.denominator ? Number((BigInt(net) * BigInt(b.cap)) / BigInt(b.denominator)) : 0;
    if (Math.abs(b.score) > b.cap || b.entry.amount + b.score < 0)
      throw new Error("Banker exposure exceeded");
    b.entry.amount += b.score;
    b.entry.totalWinLoseAmount += b.score;
    b.entry.totalBankerCount++;
    table.houseNetScore! -= b.score;
    let result = byUid.get(b.uid);
    if (!result) {
      result = {
        uid: b.uid,
        name: b.entry.name,
        icon: b.entry.icon,
        score: 0,
        take: 0,
        areas: [],
        xiaZhuData: 0,
      };
      byUid.set(b.uid, result);
    }
    result.score += b.score;
    result.areas.push({
      bankerType: b.bankerType,
      score: b.score,
      proportion: b.entry.proportion,
      take: 0,
    });
  }
  for (const [i, samples] of state(table).history.entries()) {
    samples.push(h.bankerExposure![i]);
    if (samples.length > 10) samples.shift();
  }
  const stats = [...byUid.values()];
  for (const row of stats) {
    row.take = roomFee(row.score);
    row.score -= row.take;
    row.xiaZhuData = Math.abs(row.score);
    let remaining = row.take;
    for (const area of row.areas) {
      if (!remaining || area.score <= 0) continue;
      const share = h.bankers.find((b) => b.uid === row.uid && b.bankerType === area.bankerType)!;
      const fee = Math.min(remaining, area.score);
      area.take = fee;
      area.score -= fee;
      share.score -= fee;
      share.entry.amount -= fee;
      share.entry.totalWinLoseAmount -= fee;
      table.houseNetScore! += fee;
      remaining -= fee;
    }
  }
  return stats;
}
