import { roomFee } from "../../seat/room-fee";
import { randomUUID } from "node:crypto";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import type { AuthorityRound, FinanceSettlementInput } from "../../../wallet/types";
import { usesLottery } from "../../hundred/finance";
import * as cards from "../../../games/blackjack/hand";
import * as banker from "../../../games/blackjack/banker";
import {
  isCasino,
  sideStakeProfit,
  sideTotal,
} from "../../../games/blackjack/casino";
import type {
  BlackjackBetHand,
  BlackjackIO,
  BlackjackPlayer,
  BlackjackTable,
} from "../../../games/blackjack/types";
import { ensureReservedOrForceLose, decisionFromLoseCandidate } from "../hundred/prepay-force-lose";
import { selectControlCandidate } from "../orchestrator";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";
import { buildSeatPrepayOutcome } from "./prepay-outcome";
import type { HumanLiability } from "./zjh-control";

const HOLE_SAMPLES = 48;
const HIT_SHUFFLE_TRIES = 8;

export interface BlackjackDealerPlan {
  /** Replacement hole card value (dealer[1]). */
  hole: number;
  /** Cards the dealer will draw after the hole, in order. */
  hits: number[];
}

export interface BlackjackControlPayload {
  plan: BlackjackDealerPlan | null;
}

export interface BlackjackShowdownEval {
  scores: Map<number, number>;
  liability: HumanLiability;
  humanScore: number;
}

function players(table: BlackjackTable): BlackjackPlayer[] {
  return table.hand?.players || [];
}

function isHuman(player: Pick<BlackjackPlayer, "bot">): boolean {
  return !player.bot;
}

export function hasLiveHuman(table: BlackjackTable): boolean {
  return players(table).some(isHuman);
}

function humans(table: BlackjackTable): BlackjackPlayer[] {
  return players(table).filter(isHuman);
}

function totalBet(p: BlackjackPlayer): number {
  return p.hands.reduce((n, h) => n + h.betAmount, 0);
}

/** True once the hole has been (or is about to be) publicly revealed. */
export function dealerHolePublic(table: BlackjackTable): boolean {
  const state = table.hand?.state;
  return state != null && state >= 7; // STATE.DEALER
}

export function humanStake(table: BlackjackTable): number {
  let sum = 0;
  for (const p of humans(table)) sum += totalBet(p) + (p.insuranceAmount || 0);
  return Math.max(1, sum);
}

export function humanLiability(table: BlackjackTable, humanScore: number): HumanLiability {
  const betScore = humanStake(table);
  return {
    betScore,
    payoutScore: betScore + Math.max(0, humanScore),
  };
}

function dealerCardsFromPlan(
  upcard: number,
  plan: BlackjackDealerPlan,
): number[] {
  return [upcard, plan.hole, ...plan.hits];
}

function completeDealer(
  upcard: number,
  hole: number,
  shoe: readonly number[],
): { cards: number[]; hits: number[]; consumed: number } {
  const dealer = [upcard, hole];
  let consumed = 0;
  while (cards.evaluate(dealer).pointValue <= 16 && dealer.length < 5) {
    const next = shoe[consumed];
    if (next == null) break;
    dealer.push(next);
    consumed += 1;
  }
  return { cards: dealer, hits: dealer.slice(2), consumed };
}

function handProfit(hand: BlackjackBetHand, dealer: readonly number[]): number {
  return cards.profit(hand, dealer);
}

/** Full dealer cards for scoring: finish hitting from the undealt shoe when needed. */
export function resolvedDealerCards(table: BlackjackTable): number[] {
  const hand = table.hand;
  if (!hand || hand.dealer.length < 2) return hand?.dealer?.slice() || [];
  if (hand.state != null && hand.state >= 7 && cards.evaluate(hand.dealer).pointValue > 16) {
    return hand.dealer.slice();
  }
  if (hand.dealer.length >= 5 || cards.evaluate(hand.dealer).pointValue > 16) {
    return hand.dealer.slice();
  }
  const upcard = hand.dealer[0]!;
  const hole = hand.dealer[1]!;
  return completeDealer(upcard, hole, undealtCards(table)).cards;
}

/** Camp human net vs dealer (all non-bot seats). Controllability uses this total. */
export function computeBlackjackHumanScore(
  table: BlackjackTable,
  dealerOverride?: readonly number[],
): number {
  const hand = table.hand;
  if (!hand) return 0;
  const dealer = dealerOverride || resolvedDealerCards(table);
  let total = 0;
  for (const p of humans(table)) {
    let gameScore = 0;
    for (const h of p.hands) gameScore += handProfit(h, dealer);
    total += gameScore + (p.insuranceProfit || 0);
  }
  return total;
}

export function evaluateBlackjackShowdown(table: BlackjackTable): BlackjackShowdownEval {
  const dealer = resolvedDealerCards(table);
  const humanScore = computeBlackjackHumanScore(table, dealer);
  const scores = new Map<number, number>();
  for (const p of players(table)) {
    let gameScore = 0;
    for (const h of p.hands) gameScore += handProfit(h, dealer);
    scores.set(p.uid, gameScore + (p.insuranceProfit || 0));
  }
  return {
    scores,
    humanScore,
    liability: humanLiability(table, humanScore),
  };
}

/** Upcard + hole must not form a blackjack if the CHECK phase already treated it as non-BJ. */
function wouldBeBlackjack(upcard: number, hole: number): boolean {
  return cards.evaluate([upcard, hole]).handType === 5;
}

function undealtCards(table: BlackjackTable): number[] {
  const hand = table.hand;
  if (!hand) return [];
  return hand.deck.slice(hand.cursor);
}

function naturalPlan(table: BlackjackTable): BlackjackDealerPlan | null {
  const hand = table.hand;
  if (!hand || hand.dealer.length < 2) return null;
  const upcard = hand.dealer[0]!;
  const hole = hand.dealer[1]!;
  const sim = completeDealer(upcard, hole, undealtCards(table));
  return { hole, hits: sim.hits };
}

/**
 * Search replacement hole + hit sequence from the undealt shoe that minimizes
 * live-human net score. Preserves CHECK-phase blackjack status.
 */
export function findBlackjackDealerPlan(
  table: BlackjackTable,
  random: () => number = Math.random,
): BlackjackDealerPlan | null {
  const hand = table.hand;
  if (!hand || hand.dealer.length < 2 || dealerHolePublic(table)) return null;
  if (!humans(table).length) return null;

  const upcard = hand.dealer[0]!;
  const currentHole = hand.dealer[1]!;
  const naturalScore = computeBlackjackHumanScore(table);
  if (naturalScore <= 0) return null;

  const naturalIsBj = wouldBeBlackjack(upcard, currentHole);
  const shoe = undealtCards(table);

  const best: { current: { plan: BlackjackDealerPlan; score: number } | null } = {
    current: null,
  };

  const consider = (hole: number, remaining: readonly number[]) => {
    if (wouldBeBlackjack(upcard, hole) !== naturalIsBj) return;
    const base = completeDealer(upcard, hole, remaining);
    const score = computeBlackjackHumanScore(table, base.cards);
    if (!best.current || score < best.current.score) {
      best.current = { plan: { hole, hits: base.hits }, score };
    }
    // Try a few reshuffles of the remaining shoe for alternate hit lines.
    for (let t = 0; t < HIT_SHUFFLE_TRIES && best.current.score > 0; t += 1) {
      const shuffled = remaining.slice();
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        const tmp = shuffled[i]!;
        shuffled[i] = shuffled[j]!;
        shuffled[j] = tmp;
      }
      const alt = completeDealer(upcard, hole, shuffled);
      const altScore = computeBlackjackHumanScore(table, alt.cards);
      if (altScore < best.current.score)
        best.current = { plan: { hole, hits: alt.hits }, score: altScore };
    }
  };

  // Always evaluate the natural hole with optional hit reshuffles.
  consider(currentHole, shoe);

  // Sample alternate hole cards from the undealt shoe (swap into hole).
  const tried = new Set<number>([currentHole]);
  const limit = Math.min(HOLE_SAMPLES, shoe.length);
  for (let i = 0; i < limit; i += 1) {
    const idx = i < shoe.length
      ? (i < HOLE_SAMPLES / 2 ? i : Math.floor(random() * shoe.length))
      : -1;
    if (idx < 0) break;
    const hole = shoe[idx]!;
    if (tried.has(hole) && i >= shoe.length) continue;
    tried.add(hole);
    const remaining = shoe.slice(0, idx).concat(shoe.slice(idx + 1));
    // Put the displaced current hole back into the remaining pool.
    remaining.push(currentHole);
    consider(hole, remaining);
    if (best.current && best.current.score <= 0) break;
  }

  if (!best.current || best.current.score >= naturalScore) return null;
  return best.current.plan;
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  plan: BlackjackDealerPlan | null,
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload: { plan } satisfies BlackjackControlPayload,
  };
}

function liabilityForPlan(table: BlackjackTable, plan: BlackjackDealerPlan): HumanLiability {
  const upcard = table.hand!.dealer[0]!;
  const dealer = dealerCardsFromPlan(upcard, plan);
  const humanScore = computeBlackjackHumanScore(table, dealer);
  return humanLiability(table, humanScore);
}

export function buildBlackjackCandidates(table: BlackjackTable): ControlCandidate[] {
  const natural = evaluateBlackjackShowdown(table);
  const naturalCandidate = candidateOf(
    "natural",
    "NATURAL",
    natural.liability,
    naturalPlan(table),
  );
  if (!humans(table).length) return [naturalCandidate];
  if (natural.humanScore <= 0) return [naturalCandidate];
  if (dealerHolePublic(table)) return [naturalCandidate];
  const plan = findBlackjackDealerPlan(table);
  if (!plan) return [naturalCandidate];
  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", liabilityForPlan(table, plan), plan),
  ];
}

function syncShoeCard(table: BlackjackTable, deckIndex: number, card: number): void {
  const hand = table.hand;
  if (!hand) return;
  hand.deck[deckIndex] = card;
  const shoe = table.shoe;
  if (!shoe) return;
  // hand.deck is a slice copy from shoe at begin; keep both aligned for later draws.
  const shoeIndex = shoe.cursor - hand.cursor + deckIndex;
  if (shoeIndex >= 0 && shoeIndex < shoe.cards.length) shoe.cards[shoeIndex] = card;
}

/**
 * Apply a dealer hole / hit plan before DEALER reveal. Swaps undealt shoe
 * cards into the hole index and upcoming draw slots. Does not touch player hands.
 */
export function applyBlackjackDecision(table: BlackjackTable, decision: ControlDecision): boolean {
  if (decision.selectedCandidateId === "natural") return false;
  const payload = decision.candidate.payload as BlackjackControlPayload | undefined;
  const plan = payload?.plan;
  const hand = table.hand;
  if (!plan || !hand || hand.dealer.length < 2 || dealerHolePublic(table)) return false;

  const upcard = hand.dealer[0]!;
  const currentHole = hand.dealer[1]!;
  if (wouldBeBlackjack(upcard, plan.hole) !== wouldBeBlackjack(upcard, currentHole)) {
    return false;
  }

  // Hole card lives at deck index 1 (dealer draws first two cards of the hand).
  const holeIndex = 1;
  if (hand.deck[holeIndex] !== currentHole && hand.dealer[1] === currentHole) {
    // Deck may already diverge in tests; still update dealer state from plan.
  }

  if (plan.hole !== currentHole) {
    // Find plan.hole in undealt region (or leave hole as-is if not found — use direct write).
    let swapAt = -1;
    for (let i = hand.cursor; i < hand.deck.length; i += 1) {
      if (hand.deck[i] === plan.hole) {
        swapAt = i;
        break;
      }
    }
    if (swapAt >= 0) {
      const displaced = hand.deck[holeIndex]!;
      syncShoeCard(table, holeIndex, plan.hole);
      syncShoeCard(table, swapAt, displaced);
    } else {
      syncShoeCard(table, holeIndex, plan.hole);
    }
    hand.dealer[1] = plan.hole;
  }

  // Prefetch hit sequence into upcoming shoe order.
  let writeAt = hand.cursor;
  const used = new Set<number>();
  for (const hit of plan.hits) {
    let found = -1;
    for (let i = writeAt; i < hand.deck.length; i += 1) {
      if (hand.deck[i] === hit && !used.has(i)) {
        found = i;
        break;
      }
    }
    if (found < 0) {
      for (let i = hand.cursor; i < hand.deck.length; i += 1) {
        if (i === writeAt) continue;
        if (hand.deck[i] === hit && !used.has(i)) {
          found = i;
          break;
        }
      }
    }
    if (found >= 0 && found !== writeAt) {
      const tmp = hand.deck[writeAt]!;
      syncShoeCard(table, writeAt, hand.deck[found]!);
      syncShoeCard(table, found, tmp);
    } else if (found < 0) {
      syncShoeCard(table, writeAt, hit);
    }
    used.add(writeAt);
    writeAt += 1;
  }

  return true;
}

function controlRoute(table: BlackjackTable): {
  gameId: number;
  level: number;
  agent: number;
} | null {
  const gameId = Number(table.cfg?.game_number);
  const level = Number(table.cfg?.finance_level);
  const agent = Number(table.agentId);
  if (!Number.isSafeInteger(gameId) || gameId <= 0) return null;
  if (table.cfg?.finance_level == null || table.cfg.finance_level === "") return null;
  if (!Number.isInteger(level) || level < 0 || level > 0xffffffff) return null;
  if (!Number.isInteger(agent) || agent < 0 || agent > 0xffffffff) return null;
  return { gameId, level, agent };
}

function seatFinanceRound(table: BlackjackTable): { inning: number } {
  const inning = Number(table.currentInning);
  const holder = table as BlackjackTable & { lotteryRound?: { inning: number } };
  if (!holder.lotteryRound || holder.lotteryRound.inning !== inning) {
    holder.lotteryRound = { inning };
  }
  return holder.lotteryRound;
}

function humanSession(
  table: BlackjackTable,
  io?: BlackjackIO,
) {
  const human = humans(table)[0];
  if (!human) return undefined;
  return io?.sessionFor?.(human.uid) || {
    userId: human.uid,
    currency: "CNY",
    bot: false,
  };
}

export async function selectBlackjackControl(
  io: BlackjackIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  },
  table: BlackjackTable,
): Promise<ControlDecision | null> {
  if (!hasLiveHuman(table)) return null;
  if (dealerHolePublic(table)) {
    io.log?.warn?.(
      "Blackjack pool control skipped: dealer hole already public",
      table.roomId,
    );
    return null;
  }
  const route = controlRoute(table);
  if (!route) {
    io.log?.warn?.(
      "Blackjack pool control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return null;
  const controller = wallet.lotteryFor?.(table as never);
  if (!controller?.getPoolControlDecision) return null;

  const candidates = buildBlackjackCandidates(table);
  if (!candidates.some((c) => c.id === "lose")) return null;

  const human = humanSession(table, io);
  const round = seatFinanceRound(table);
  const identity = controller.identity(table as never, round);
  const finance: PoolControlFinance = {
    finance(_method, request, agent) {
      return controller.getPoolControlDecision({
        ...request,
        agent: agent ?? request.agent,
      });
    },
  };
  return selectControlCandidate(
    { finance },
    {
      requestId: randomUUID(),
      roundId: identity.roundId || `gg-${table.roomId}-${table.currentInning}`,
      gameId: route.gameId,
      agent: route.agent,
      level: route.level,
      currencyType: (human as { currency?: string } | undefined)?.currency || "CNY",
      userId: Number((human as { userId?: number } | undefined)?.userId) || 0,
      candidates,
      preferredMode: "NATURAL",
      roomId: table.roomId,
      roomType: table.roomType,
      tableId: table.roomId,
    },
  );
}

/**
 * Lottery / round-finance business validation rejects must not rewrite cards.
 * Pool shortage, uncertain ack, and transport failures still forceLose.
 */
export function isPrepayBusinessValidationReject(error: unknown): boolean {
  if ((error as { prepayValidation?: boolean } | undefined)?.prepayValidation) return true;
  if ((error as { uncertain?: boolean } | undefined)?.uncertain) return false;
  const code = String((error as { code?: unknown } | undefined)?.code ?? "");
  const reason = String((error as { reason?: unknown } | undefined)?.reason ?? "");
  const message = error instanceof Error ? error.message : String(error ?? "");
  const text = `${code}\n${reason}\n${message}`;
  // INSUFFICIENT_POOL is thrown via fail(reason) with code FINANCE_REJECTED.
  if (/INSUFFICIENT_POOL|NO_ENOUGH_POOL/i.test(text)) return false;
  if (/BET_MISMATCH|PARAMS_INVALID|INVALID_REQUEST/i.test(text)) return true;
  if (
    /Settlement must cover every active account/i.test(message) ||
    /account without accepted wagers/i.test(message) ||
    /Invalid funded banker result/i.test(message) ||
    /Financial account identity mismatch/i.test(message) ||
    /PrePay must cover every active account/i.test(message) ||
    /Casino PrePay missing bankerResult/i.test(message)
  )
    return true;
  if (/^FINANCE_REJECTED$/i.test(code) || /^FINANCE_REJECTED$/i.test(reason)) return true;
  return false;
}

/** @deprecated Prefer isPrepayBusinessValidationReject; kept for call-site compatibility. */
export function isBlackjackPrepayValidationError(error: unknown): boolean {
  return isPrepayBusinessValidationReject(error);
}

/** True when PrePay items carry positive payout / banker net responsibility. */
export function blackjackItemsNeedPrepay(
  items: readonly FinanceSettlementInput[],
): boolean {
  for (const item of items) {
    if (item.netScore !== undefined) {
      if (Number(item.netScore) > 0) return true;
      continue;
    }
    if (Number(item.payout) > 0) return true;
  }
  return false;
}

function assertBlackjackPrepayAccountsCovered(
  table: BlackjackTable,
  items: readonly FinanceSettlementInput[],
): void {
  const covered = new Set(items.map((item) => Number(item.session.userId)));
  const missing: number[] = [];
  for (const player of humans(table)) {
    if (!covered.has(Number(player.uid))) missing.push(Number(player.uid));
  }
  if (isCasino(table)) {
    for (const uid of table.hand?.sideWagers?.keys() || []) {
      if (!covered.has(Number(uid))) missing.push(Number(uid));
    }
    for (const b of table.hand?.bankers || []) {
      if (!covered.has(Number(b.uid))) missing.push(Number(b.uid));
    }
  }
  if (!missing.length) return;
  throw Object.assign(
    new Error(
      `PrePay must cover every active account exactly once (missing ${[...new Set(missing)].join(",")})`,
    ),
    { code: "FINANCE_REJECTED", prepayValidation: true },
  );
}

/**
 * PrePay items for settleFinance: every lottery account exactly once.
 * Casino adds side-wager and registered banker accounts with known liability.
 */
export function buildBlackjackPrepayItems(
  table: BlackjackTable,
  io?: BlackjackIO,
): FinanceSettlementInput[] {
  const hand = table.hand;
  const evaled = evaluateBlackjackShowdown(table);
  const dealer = resolvedDealerCards(table);
  const books = (
    hand as { lotterySeatBooks?: Map<number, { session?: FinanceSettlementInput["session"] }> } | null | undefined
  )?.lotterySeatBooks;
  const byUid = new Map<number, FinanceSettlementInput>();
  const net = new Map<number, number>();
  for (const player of humans(table)) {
    const book = books?.get(Number(player.uid));
    const session =
      book?.session ||
      io?.sessionFor?.(player.uid) ||
      ({ userId: player.uid, currency: "CNY", bot: false } as FinanceSettlementInput["session"]);
    const score = evaled.scores.get(player.uid) || 0;
    net.set(player.uid, score);
    // Carry-wager settle payout = stake returned + net score (floored at 0).
    byUid.set(Number(player.uid), {
      session,
      payout: Math.max(0, totalBet(player) + (player.insuranceAmount || 0) + score),
    });
  }

  function netItems() {
    return [...byUid].map(([uid, item]) => {
      const fee = roomFee(net.get(uid) || 0);
      return { ...item, payout: item.payout - fee, pump: hand?.bankers?.length ? 0 : fee };
    });
  }
  if (!isCasino(table) || !hand) return netItems();

  const mainGameScores = new Map<number, number>();
  for (const p of players(table)) {
    let gameScore = 0;
    for (const h of p.hands) gameScore += handProfit(h, dealer);
    mainGameScores.set(p.uid, gameScore);
  }

  let anteSideProfit = 0;
  let specialSideProfit = 0;
  for (const [uid, { session, seats }] of hand.sideWagers || []) {
    let bet = 0;
    let profit = 0;
    for (const [target, stake] of seats) {
      bet += sideTotal(stake);
      const side = sideStakeProfit(stake, target, mainGameScores.get(target.uid) || 0);
      profit += side.total;
      anteSideProfit += side.anteProfit;
      specialSideProfit += side.pairProfit + side.notPairProfit;
    }
    const key = Number(uid);
    net.set(key, (net.get(key) || 0) + profit);
    const prior = byUid.get(key);
    if (prior) {
      prior.payout = Math.max(0, prior.payout + bet + profit);
    } else {
      byUid.set(key, {
        session,
        payout: Math.max(0, bet + profit),
      });
    }
  }

  const items: FinanceSettlementInput[] = netItems();
  if (!hand.bankers?.length) return items;

  const wallet = io ? walletOf(io) : undefined;
  if (!wallet?.bankerResult) {
    throw Object.assign(new Error("Casino PrePay missing bankerResult for registered bankers"), {
      code: "FINANCE_REJECTED",
      prepayValidation: true,
    });
  }
  const transfers = banker.previewTransfers(
    table,
    [...mainGameScores.entries()].map(([uid, gameScore]) => ({ uid, gameScore })),
    { anteProfit: anteSideProfit, specialProfit: specialSideProfit },
  );
  for (const value of transfers.values()) {
    items.push(wallet.bankerResult(table, value, false));
  }
  return items;
}

function forceBlackjackHumanLose(io: BlackjackIO, table: BlackjackTable): void {
  if (dealerHolePublic(table)) {
    io.log?.error?.(
      "Blackjack PrePay failed; dealer hole already public, keeping natural",
      table.roomId,
    );
    return;
  }
  const lose = buildBlackjackCandidates(table).find((c) => c.id === "lose");
  if (lose) {
    applyBlackjackDecision(table, decisionFromLoseCandidate(lose));
    return;
  }
  io.log?.error?.(
    "Blackjack PrePay failed; no undealt dealer plan, keeping natural",
    table.roomId,
  );
}

/**
 * Deal-time / pre-reveal proof: either humans already lose on natural dealer
 * completion, or a undealt hole/hit plan exists that brings human net ≤ 0.
 */
export function canForceBlackjackHumanLose(
  table: BlackjackTable,
  random: () => number = Math.random,
): boolean {
  if (!hasLiveHuman(table)) return true;
  if (dealerHolePublic(table)) return computeBlackjackHumanScore(table) <= 0;
  if (computeBlackjackHumanScore(table) <= 0) return true;
  const plan = findBlackjackDealerPlan(table, random);
  if (!plan) return false;
  const upcard = table.hand!.dealer[0]!;
  return computeBlackjackHumanScore(table, dealerCardsFromPlan(upcard, plan)) <= 0;
}

const DEAL_RESHUFFLE_ATTEMPTS = 40;

/**
 * After initial two-card deal (before public commit): reshuffle the remaining
 * shoe and redeal until forceLose can land, or exhaust and keep the last deal.
 */
/** Skip when no live human — all-bot tables deal the natural shoe immediately. */
export function ensureBlackjackDealControllable(
  io: BlackjackIO & { log?: { warn?(...args: unknown[]): void } },
  table: BlackjackTable,
  redeal: (rng: () => number) => void,
  attempts = DEAL_RESHUFFLE_ATTEMPTS,
  rng: () => number = Math.random,
): void {
  if (!table.hand || !hasLiveHuman(table)) return;
  if (canForceBlackjackHumanLose(table, rng)) return;
  for (let n = 0; n < attempts; n += 1) {
    redeal(rng);
    if (canForceBlackjackHumanLose(table, rng)) return;
  }
  io.log?.warn?.(
    "Blackjack deal not controllable after reshuffles; later PrePay fail may only log",
    table.roomId,
  );
}

/**
 * Sequence (product): PrePay natural first → on failure rewrite undealt dealer
 * hole/hits → then reveal. Do not control before PrePay.
 */
export async function ensureBlackjackReservedOrForceLose(
  io: BlackjackIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  },
  table: BlackjackTable,
): Promise<void> {
  const hand = table.hand;
  if (!hand || !hasLiveHuman(table)) return;
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return;
  if (!wallet.awaitReserveLottery && !wallet.reserveLottery) return;

  let items: FinanceSettlementInput[];
  try {
    // Whole-round items (main + side + banker): do not gate on humanScore alone.
    items = buildBlackjackPrepayItems(table, io);
    if (!items.length) return;
    assertBlackjackPrepayAccountsCovered(table, items);
  } catch (error) {
    if (isPrepayBusinessValidationReject(error)) {
      io.log?.error?.(
        "Blackjack PrePay account coverage/params invalid; skipping control",
        error,
      );
      throw error;
    }
    throw error;
  }
  if (!blackjackItemsNeedPrepay(items)) return;
  const outcome = buildSeatPrepayOutcome(table.roomId, table.currentInning, items);
  const round = hand as unknown as AuthorityRound;
  await ensureReservedOrForceLose({
    tryReserve: async () => {
      if (wallet.awaitReserveLottery) {
        await wallet.awaitReserveLottery(table as never, round, items, outcome);
      } else {
        await Promise.resolve(wallet.reserveLottery!(table as never, round, items, outcome));
      }
      round.seatReserveOutcome = outcome;
      delete round.seatRejectedPrepayOutcome;
    },
    forceLose: () => {
      round.seatRejectedPrepayOutcome = outcome;
      forceBlackjackHumanLose(io, table);
    },
    log: io.log,
    context: "Blackjack PrePay failed once; forcing PLAYER_LOSE without retry",
    shouldForceLose: (error) => !isPrepayBusinessValidationReject(error),
  });
}
