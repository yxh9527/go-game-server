import { randomUUID } from "node:crypto";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import { usesLottery } from "../../hundred/finance";
import * as cards from "../../../games/blackjack/hand";
import type {
  BlackjackBetHand,
  BlackjackIO,
  BlackjackPlayer,
  BlackjackTable,
} from "../../../games/blackjack/types";
import { selectControlCandidate } from "../orchestrator";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";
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

  let best: { plan: BlackjackDealerPlan; score: number } | null = null;

  const consider = (hole: number, remaining: readonly number[]) => {
    if (wouldBeBlackjack(upcard, hole) !== naturalIsBj) return;
    const base = completeDealer(upcard, hole, remaining);
    const score = computeBlackjackHumanScore(table, base.cards);
    if (!best || score < best.score) {
      best = { plan: { hole, hits: base.hits }, score };
    }
    // Try a few reshuffles of the remaining shoe for alternate hit lines.
    for (let t = 0; t < HIT_SHUFFLE_TRIES && best.score > 0; t += 1) {
      const shuffled = remaining.slice();
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        const tmp = shuffled[i]!;
        shuffled[i] = shuffled[j]!;
        shuffled[j] = tmp;
      }
      const alt = completeDealer(upcard, hole, shuffled);
      const altScore = computeBlackjackHumanScore(table, alt.cards);
      if (altScore < best.score) best = { plan: { hole, hits: alt.hits }, score: altScore };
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
    if (best && best.score <= 0) break;
  }

  if (!best || best.score >= naturalScore) return null;
  return best.plan;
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
