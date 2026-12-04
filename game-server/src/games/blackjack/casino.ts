import type {
  BlackjackTable,
  BlackjackMember,
  BlackjackSession,
  BlackjackIO,
  BlackjackSettlement,
  BlackjackBankerResult,
  BlackjackRequest,
  CasinoContext,
  CasinoSeatInput,
  CasinoStateInput,
  CasinoStateExtension,
} from "./types.ts";
import type {
  CasinoWalletFacade,
  CasinoFinanceResult,
  CasinoBankerAccount,
} from "./wallet-contract.ts";
import { rel } from "../../rel.ts";
const version = new URL(import.meta.url).searchParams.get("v") || "0";
const { debit, walletOf, walletSucceeded, walletBalance } = await rel<CasinoWalletFacade>(
  import.meta.url,
  "../../wallet/index.ts",
  version,
);

// Native LiveBlackJack uses five fixed display seats, without Bjk rotation.
// Keep storage positions contiguous for the shared seat/robot/lifecycle code.
export const DISPLAY_SEATS = Object.freeze([1, 2, 3, 5, 6]);
export const isCasino = (table: Pick<BlackjackTable, "playMode">): boolean => table.playMode === 1;
export const displaySeat = (pos: number | undefined): number =>
  pos === undefined ? -1 : (DISPLAY_SEATS[pos] ?? -1);
// Unlike ordinary Bjk, the native casino has no CARRYIN_RESULT listener or
// carry request. A seat uses its account's available money; only accepted
// wagers enter the shared table escrow. Never transfer the whole wallet.
export const availablePoint = (
  member: Pick<BlackjackMember, "point" | "casinoWalletSession"> | undefined,
): number =>
  (member?.point || 0) +
  (member?.casinoWalletSession?.availableBalance ?? member?.casinoWalletSession?.wallet ?? 0);
export function bindWalletSeat(
  member: BlackjackMember | undefined,
  session: BlackjackSession,
): void {
  if (!member || member.bot || session.bot) return;
  member.casinoWalletSession = session;
  delete member.carryDeadline;
  member.carryLeftTime = 0;
}
export function fundWager(
  io: BlackjackIO,
  table: BlackjackTable,
  member: BlackjackMember,
  amount: number,
): boolean {
  const session = member.casinoWalletSession;
  if (!session) return false;
  const finance = walletOf(io).lotteryFor?.(table);
  const result = debit(
    session,
    amount,
    io,
    finance
      ? {
          finance: {
            kind: "bet",
            table,
            round: table.hand,
            bets: [{ areaId: "casino-seat", amount }],
          },
        }
      : undefined,
  );
  if (!walletSucceeded(result)) {
    const balance = walletBalance(result);
    if (balance !== undefined && Number.isSafeInteger(balance) && balance >= 0)
      session.wallet = balance;
    return false;
  }
  table.casinoWalletDirty ||= new Map();
  const previous = table.casinoWalletDirty.get(member.uid);
  table.casinoWalletDirty.set(member.uid, { session, revision: (previous?.revision || 0) + 1 });
  return true;
}

export function settleFinance(
  io: BlackjackIO,
  table: BlackjackTable,
  results: readonly BlackjackSettlement[],
  bankerResults: readonly BlackjackBankerResult[],
): void {
  const wallet = walletOf(io);
  if (!isCasino(table) || !wallet.lotteryFor?.(table)) return;
  const financial: CasinoFinanceResult[] = [];
  for (const result of results) {
    const member =
        table.members.find((m) => m.uid === result.uid) ||
        table.hand!.players.find((p) => p.uid === result.uid)?.member,
      session = member?.casinoWalletSession;
    if (!session || !member || member.bot) continue;
    const bet = result.xiaZhuData,
      payout = bet + result.score;
    if (bet === 0 && payout === 0) continue;
    if (!Number.isSafeInteger(payout) || payout < 0 || member.point !== payout)
      throw new Error("Casino payout does not match funded wager");
    // Casino seats never carry a persistent stack: the unified settlement pays
    // the account immediately, and the display uses account funds thereafter.
    member.point = 0;
    wallet.credit!(session, payout, {
      finance: { kind: "payout", table, round: table.hand },
      table,
    });
    financial.push({ session, payout, record: JSON.parse(JSON.stringify(result)) });
  }
  const byUid = new Map<number, CasinoBankerAccount>();
  for (const b of table.hand!.bankers || []) {
    const value = byUid.get(b.uid) || {
      session: b.entry.session,
      member: b.entry.collateralMember,
      score: 0,
      cap: 0,
    };
    value.score += b.score;
    value.cap += b.cap;
    byUid.set(b.uid, value);
  }
  // The Lottery branch uses the configured authoritative provider's methods.
  for (const value of byUid.values()) financial.push(wallet.bankerResult!(table, value, true));
  wallet.settleLottery!(table, table.hand!, financial, {
    roomId: table.roomId,
    inning: table.currentInning,
    playMode: 1,
    results: JSON.parse(JSON.stringify(results)),
    bankers: JSON.parse(JSON.stringify(bankerResults)),
  });
}
export function flushWalletFunding(ctx: CasinoContext): Promise<void> | void {
  const { table } = ctx;
  if (table.casinoWalletTask) return table.casinoWalletTask;
  if (!table.casinoWalletDirty?.size) return;
  const task = (async () => {
    for (const [uid, entry] of [...table.casinoWalletDirty!]) {
      await walletOf(ctx).persist!(entry.session);
      if (table.casinoWalletDirty!.get(uid) === entry) table.casinoWalletDirty!.delete(uid);
    }
  })();
  table.casinoWalletTask = task;
  const clear = () => {
    if (table.casinoWalletTask === task) delete table.casinoWalletTask;
  };
  task.then(clear, (error: unknown) => {
    clear();
    ctx.runtime?.log?.error(
      "casino wager persistence failed; will retry",
      error instanceof Error ? error.message : String(error),
    );
  });
  return task;
}
export function nativeState<T extends CasinoStateInput>(
  table: BlackjackTable,
  state: T,
  uid = 0,
): T | (T & CasinoStateExtension) {
  if (!isCasino(table)) return state;
  const seat = <R extends CasinoSeatInput>(row: R) => ({
    ...row,
    displaySeat: displaySeat(row.pos),
    // The original client displays mainBet + betAmount as the seat total.
    // All accepted own-seat wagers are in betAmount; no edge stake is added.
    mainBet: 0,
    myAnteBet: row.uid === Number(uid) ? row.betAmount || 0 : 0,
    myEdgeBet: 0,
    myPairBet: 0,
    myNotPairBet: 0,
    myPairOdds: 0,
    myNotPairOdds: 0,
    winStreak: table.members.find((m) => m.uid === row.uid)?.winStreak || 0,
  });
  const active = state.players?.find((p) => p.uid === state.currentActionPlayerId);
  const self = state.players?.find((p) => p.uid === Number(uid));
  return {
    ...state,
    stateStart: table.hand?.stateStart || 0,
    sideBets: {},
    sideBetLimit: { pairMaxBet: 0, notPairMaxBet: 0 },
    players: (state.players || []).map(seat),
    actionList: (state.actionList || []).map((row) => ({
      ...row,
      displaySeat: displaySeat(row.pos),
    })),
    selfAvailableActions: self?.availableActions || [],
    currentActionDisplaySeat: active ? displaySeat(active.pos) : -1,
    ...(state.settleList ? { settleList: state.settleList.map(seat) } : {}),
  };
}
export function betResponse(
  io: BlackjackIO,
  table: BlackjackTable,
  uid: number | undefined,
  body: BlackjackRequest,
  code: number | string,
  wallet?: number,
): void {
  if (!isCasino(table)) return;
  const member = table.members.find((m) => m.uid === Number(uid));
  // The native client applies point even on rejection. Observers have no
  // carried member balance; use their actual wallet, never a synthetic zero.
  const point = member ? availablePoint(member) : (wallet ?? io.sessionFor?.(Number(uid))?.wallet);
  io.sendUser?.(Number(uid), 4556, {
    code,
    ...(point !== undefined ? { point } : {}),
    targetDisplaySeat: body.targetPos ?? (member ? displaySeat(member.pos) : -1),
    betAmount: code === 200 ? body.betAmount : 0,
    pairAmount: 0,
    notPairAmount: 0,
  });
}
export function seatBetUpdate(
  io: BlackjackIO,
  table: BlackjackTable,
  snapshot: CasinoStateInput,
): void {
  if (!isCasino(table)) return;
  const send = (uid: number): void => {
    for (const row of nativeState(table, snapshot, uid).players!) io.sendUser?.(uid, 4557, row);
  };
  io.forEachPlayer?.((session: BlackjackSession) => send(session.userId!));
}
