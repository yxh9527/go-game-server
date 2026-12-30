import { roomFee } from "../../core/seat/room-fee";
import type {
  BlackjackTable,
  BlackjackMember,
  BlackjackPlayer,
  BlackjackSession,
  BlackjackIO,
  BlackjackSettlement,
  BlackjackBankerResult,
  BlackjackRequest,
  CasinoContext,
  CasinoSeatInput,
  CasinoStateInput,
  CasinoStateExtension,
  CasinoWalletFacade,
  CasinoFinanceResult,
  CasinoBankerAccount,
  BlackjackRound,
  CasinoSideStake,
  CasinoSideResult,
  CasinoObserverSettlement,
} from "./types";
import * as walletModule from "../../wallet/index";
import { STATE } from "./messages";

const { debit, walletOf, walletSucceeded, walletBalance }: CasinoWalletFacade = walletModule;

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
  return fundAccount(io, table, session, amount);
}
export function fundAccount(
  io: BlackjackIO,
  table: BlackjackTable,
  session: BlackjackSession,
  amount: number,
  bets = [{ areaId: "casino-seat", amount }],
): boolean {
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
            bets,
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
  markWallet(table, session);
  return true;
}
function markWallet(table: BlackjackTable, session: BlackjackSession): void {
  const dirty = (table.casinoWalletDirty ||= new Map());
  const previous = dirty.get(session.userId!);
  dirty.set(session.userId!, { session, revision: (previous?.revision || 0) + 1 });
}

export function betAmounts(body: BlackjackRequest) {
  const values = [body.betAmount, body.pairAmount, body.notPairAmount].map((v) =>
    v === undefined ? 0 : typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : NaN,
  );
  if (values.some(Number.isNaN)) return;
  const [ante, pair, notPair] = values;
  if (body.betArea === undefined || body.betArea === 1) return { ante, pair, notPair };
  if (pair || notPair) return;
  if (body.betArea === 2) return { ante: 0, pair: ante, notPair: 0 };
  if (body.betArea === 3) return { ante: 0, pair: 0, notPair: ante };
}
export const sideTotal = (stake: CasinoSideStake): number =>
  stake.ante + stake.pair + stake.notPair;
export const sideProfit = (stake: CasinoSideStake): number =>
  (stake.anteProfit || 0) + (stake.pairProfit || 0) + (stake.notPairProfit || 0);
const areaResult = (profit: number): number => (profit > 0 ? 1 : profit < 0 ? 0 : 2);

export function pairOdds([first, second]: readonly number[]): number {
  if (first === undefined || second === undefined || first % 13 !== second % 13) return 0;
  if (first === second) return 25;
  return Math.floor(first / 13) % 2 === Math.floor(second / 13) % 2 ? 12 : 6;
}
/** Pure side-stake net for a known main-hand gameScore (no insurance). */
export function sideStakeProfit(
  stake: CasinoSideStake,
  target: Pick<BlackjackPlayer, "hole" | "hands">,
  mainGameScore: number,
): { anteProfit: number; pairProfit: number; notPairProfit: number; total: number } {
  const odds = pairOdds(target.hole);
  const risk = target.hands.reduce((sum, h) => sum + h.betAmount, 0);
  // Scale the side stake by the net result per point actually played.
  // The follower's stake stays fixed when the seat splits or doubles.
  const anteProfit =
    stake.ante && risk
      ? Number((BigInt(stake.ante) * BigInt(mainGameScore)) / BigInt(risk))
      : 0;
  const pairProfit = stake.pair ? stake.pair * (odds || -1) : 0;
  const notPairProfit = stake.notPair
    ? odds
      ? -stake.notPair
      : Math.floor((stake.notPair * 7) / 100)
    : 0;
  return {
    anteProfit,
    pairProfit,
    notPairProfit,
    total: anteProfit + pairProfit + notPairProfit,
  };
}

// One fee per account. Split it between the two credits without making either
// credit negative, even if the main hand loses and the side bets win.
export function splitFee(main: number, side: number) {
  const tax = roomFee(main + side);
  const sideTax = Math.min(tax, Math.max(0, side));
  return { tax, sideTax, mainTax: tax - sideTax };
}

export function sideSettlement(row: Pick<CasinoSeatInput, "score" | "tax">, side: number) {
  const gross = (row.score || 0) + (row.tax || 0) + side;
  const tax = roomFee(gross);
  return { score: gross - tax, tax };
}

export function settleSideWagers(hand: BlackjackRound, results: readonly Pick<BlackjackSettlement, "uid" | "gameScore">[]) {
  const main = new Map(results.map((result) => [result.uid, result.gameScore]));
  for (const { seats } of hand.sideWagers?.values() || []) {
    for (const [target, stake] of seats) {
      const profit = sideStakeProfit(stake, target, main.get(target.uid)!);
      if (stake.ante) stake.anteProfit = profit.anteProfit;
      if (stake.pair) stake.pairProfit = profit.pairProfit;
      if (stake.notPair) stake.notPairProfit = profit.notPairProfit;
    }
  }
}

export function sideReview(hand: BlackjackRound, uid: number) {
  const seats = hand.sideWagers?.get(uid)?.seats;
  if (!seats?.size) return;
  const items = [...seats]
    .map(([target, stake]) => ({
      seatPos: displaySeat(target.pos),
      anteBet: stake.ante,
      anteProfit: stake.anteProfit || 0,
      pairBet: stake.pair,
      pairProfit: stake.pairProfit || 0,
      notPairBet: stake.notPair,
      notPairProfit: stake.notPairProfit || 0,
      seatProfit: sideProfit(stake),
    }))
    .sort((a, b) => a.seatPos - b.seatPos);
  return {
    items,
    totalProfit: items.reduce((n, item) => n + item.seatProfit, 0),
    sideAnteBetTotal: items.reduce((n, item) => n + item.anteBet, 0),
    sideAnteProfitTotal: items.reduce((n, item) => n + item.anteProfit, 0),
    observerSideBet: !hand.players.some((p) => p.uid === uid && p.mainBet),
  };
}
export type SideReview = NonNullable<ReturnType<typeof sideReview>>;
export function reviewTotals(review: SideReview) {
  const total = (key: "pairBet" | "pairProfit" | "notPairBet" | "notPairProfit") =>
    review.items.reduce((sum, item) => sum + item[key], 0);
  return {
    sideAnteBetTotal: review.sideAnteBetTotal,
    sideAnteProfitTotal: review.sideAnteProfitTotal,
    pairBet: total("pairBet"),
    pairProfit: total("pairProfit"),
    notPairBet: total("notPairBet"),
    notPairProfit: total("notPairProfit"),
  };
}

export function settleFinance(
  io: BlackjackIO,
  table: BlackjackTable,
  results: readonly BlackjackSettlement[],
  bankerResults: readonly BlackjackBankerResult[],
): (BlackjackSettlement | CasinoSideResult)[] {
  if (!isCasino(table)) return [...results];
  const wallet = walletOf(io);
  const hand = table.hand!;
  const lottery = wallet.lotteryFor?.(table);
  const combined = new Map<number, BlackjackSettlement | CasinoSideResult>(
    results.map((r) => [r.uid, r]),
  );
  const financial: CasinoFinanceResult[] = [];
  const payouts = new Map<number, { session: BlackjackSession; payout: number }>();
  for (const result of results) {
    const member = hand.players.find((p) => p.uid === result.uid)?.member,
      session = member?.casinoWalletSession;
    if (!lottery || !session || !member || member.bot) continue;
    const bet = result.xiaZhuData,
      payout = bet + result.score;
    if (bet === 0 && payout === 0) continue;
    if (!Number.isSafeInteger(payout) || payout < 0 || member.point !== payout)
      throw new Error("Casino payout does not match funded wager");
    // Casino seats never carry a persistent stack: the unified settlement pays
    // the account immediately, and the display uses account funds thereafter.
    member.point = 0;
    payouts.set(result.uid, { session, payout });
  }
  for (const [uid, { session, seats }] of hand.sideWagers || []) {
    const review = sideReview(hand, uid)!;
    const bet = [...seats.values()].reduce((n, stake) => n + sideTotal(stake), 0);
    const own = combined.get(uid);
    const main = own ? own.score + (own.tax || 0) : 0;
    const { tax, sideTax } = splitFee(main, review.totalProfit);
    const sideNet = review.totalProfit - sideTax;
    const payout = bet + sideNet;
    const totals = reviewTotals(review);
    table.houseNetScore! -= sideNet;
    hand.pot! += bet;
    if (own) {
      combined.set(uid, {
        ...own,
        ...totals,
        score: own.score + sideNet,
        tax,
        xiaZhuData: own.xiaZhuData + bet,
      });
    } else {
      const result: CasinoSideResult = {
        uid,
        name: String(session.name || uid),
        icon: String(session.icon || ""),
        ...totals,
        score: sideNet,
        tax,
        xiaZhuData: bet,
        observerSideBet: true,
      };
      combined.set(uid, result);
      hand.statsPlayers!.push({ ...result, departureSession: session });
    }
    payouts.set(uid, { session, payout: payout + (payouts.get(uid)?.payout || 0) });
  }
  for (const [uid, { session, payout }] of payouts) {
    const outcome = wallet.credit!(session, payout, {
      ...(lottery ? { finance: { kind: "payout" as const, table, round: hand } } : {}),
      table,
    });
    if (!walletSucceeded(outcome)) throw new Error("Casino payout was not accepted");
    if (!lottery) markWallet(table, session);
    const result = combined.get(uid)!;
    if ("point" in result)
      result.point = availablePoint(hand.players.find((p) => p.uid === uid)?.member);
    const review = sideReview(hand, uid);
    financial.push({
      session,
      payout,
      // BANKER_NET requires pump=0 for every account. The fee is included
      // in the net payout and retained in the player record in both modes.
      pump: hand.bankers?.length ? 0 : result.tax,
      record: JSON.parse(JSON.stringify({ ...result, ...(review && { sideBetReview: review }) })),
    });
    if (review?.observerSideBet) io.sendUser?.(uid, 9212, session.wallet);
  }
  if (!lottery) return [...combined.values()];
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
  for (const [uid, value] of byUid) {
    const item = wallet.bankerResult!(table, value, true);
    const banker = bankerResults.find((r) => r.uid === uid);
    financial.push({ ...item, record: { ...(item.record as object), tax: banker?.take || 0 } });
  }
  // Wallet-mode casino settles here (finishSeatFinance no-ops). Reuse the
  // PrePay outcome so settleLottery outcomeHash matches the reservation.
  const reserved = (hand as { seatReserveOutcome?: unknown }).seatReserveOutcome;
  wallet.settleLottery!(
    table,
    hand,
    financial,
    reserved ?? {
      roomId: table.roomId,
      inning: table.currentInning,
      playMode: 1,
      results: JSON.parse(JSON.stringify([...combined.values()])),
      bankers: JSON.parse(JSON.stringify(bankerResults)),
    },
  );
  return [...combined.values()];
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
  const hand = state.gameState === STATE.END ? undefined : table.hand;
  const sideBets: CasinoStateExtension["sideBets"] = {};
  const totals = new Map<number, CasinoSideStake>();
  for (const [bettor, { seats }] of hand?.sideWagers || []) {
    const bySeat: Record<number, CasinoSideStake> = (sideBets[bettor] = {});
    for (const [target, stakes] of seats) {
      const pos = displaySeat(target.pos);
      bySeat[pos] = { ...stakes };
      const total = totals.get(pos) || { ante: 0, pair: 0, notPair: 0 };
      total.ante += stakes.ante;
      total.pair += stakes.pair;
      total.notPair += stakes.notPair;
      totals.set(pos, total);
    }
  }
  const seat = <R extends CasinoSeatInput>(row: R) => {
    const pos = displaySeat(row.pos);
    const mine = sideBets[uid]?.[pos];
    const total = totals.get(pos);
    const player = hand?.players.find((p) => p.uid === row.uid);
    const hole = player?.hole;
    const odds = hole ? pairOdds(hole) : 0;
    const main = player?.hands.reduce((n, h) => n + h.score, 0) || 0;
    return {
      ...row,
      displaySeat: pos,
      // The client adds betAmount and mainBet for the public main/follow count.
      mainBet: total?.ante || 0,
      pairBet: total?.pair || 0,
      notPairBet: total?.notPair || 0,
      myAnteBet: row.uid === Number(uid) ? row.betAmount || 0 : 0,
      myEdgeBet: mine?.ante || 0,
      myPairBet: mine?.pair || 0,
      myNotPairBet: mine?.notPair || 0,
      myPairOdds: mine?.pair ? odds : 0,
      myNotPairOdds: mine?.notPair && hole?.length === 2 && !odds ? 0.07 : 0,
      winStreak: table.members.find((m) => m.uid === row.uid)?.winStreak || 0,
      ...(hand?.settled && player
        ? { betAreaResults: [areaResult(main), areaResult(main), odds ? 1 : 0, odds ? 0 : 1] }
        : {}),
    };
  };
  const active = state.players?.find((p) => p.uid === state.currentActionPlayerId);
  const self = state.players?.find((p) => p.uid === Number(uid));
  const own = hand?.settled ? hand.sideWagers?.get(uid) : undefined;
  const ownReview = own ? sideReview(hand!, uid) : undefined;
  const settleList = state.settleList?.map((row) =>
    seat(
      ownReview && row.uid === uid
        ? {
            ...row,
            ...sideSettlement(row, ownReview.totalProfit),
            point: availablePoint(hand?.players.find((p) => p.uid === uid)?.member),
          }
        : row,
    ),
  );
  if (settleList && own && ownReview?.observerSideBet && !settleList.some((r) => r.uid === uid)) {
    const result: CasinoObserverSettlement = {
      uid,
      pos: -1,
      observerSideBet: true,
      name: String(own.session.name || uid),
      icon: String(own.session.icon || ""),
      ...sideSettlement({}, ownReview.totalProfit),
      point: own.session.wallet || 0,
      xiaZhuData: [...own.seats.values()].reduce((n, stake) => n + sideTotal(stake), 0),
    };
    settleList.push(seat(result));
  }
  const { pairMinBet, pairMaxBet, notPairMinBet, notPairMaxBet } = hand?.rules || table.roomRules;
  return {
    ...state,
    stateStart: table.hand?.stateStart || 0,
    sideBets,
    sideBetLimit: { pairMinBet, pairMaxBet, notPairMinBet, notPairMaxBet },
    players: (state.players || []).map(seat),
    actionList: (state.actionList || []).map((row) => ({
      ...row,
      displaySeat: displaySeat(row.pos),
    })),
    selfAvailableActions: self?.availableActions || [],
    currentActionDisplaySeat: active ? displaySeat(active.pos) : -1,
    ...(settleList ? { settleList } : {}),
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
  const accepted = code === 200 ? betAmounts(body) : undefined;
  io.sendUser?.(Number(uid), 4556, {
    code,
    ...(point !== undefined ? { point } : {}),
    targetDisplaySeat: body.targetPos ?? (member ? displaySeat(member.pos) : -1),
    betAmount: accepted?.ante || 0,
    pairAmount: accepted?.pair || 0,
    notPairAmount: accepted?.notPair || 0,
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
