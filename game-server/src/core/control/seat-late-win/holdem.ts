import { holdemSettlement } from "../../../games/holdem/settlement";
import { randomUUID } from "node:crypto";
import { makeDeck, shuffle } from "../../cards/deck";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import type { AuthorityRound, FinanceSettlementInput } from "../../../wallet/types";
import { usesLottery } from "../../hundred/finance";
import { awardPots } from "../../../games/holdem/pots";
import { compareRank, evaluate7 } from "../../../games/holdem/cards";
import type {
  HoldemHand,
  HoldemIO,
  HoldemPlayer,
  HoldemTable,
  PlayingHoldemTable,
} from "../../../games/holdem/types";
import { ensureReservedOrForceLose, decisionFromLoseCandidate } from "../hundred/prepay-force-lose";
import { buildSeatPrepayOutcome } from "../seat/prepay-outcome";
import { decideLateWin } from "./decide";
import type { HumanLiability } from "./types";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";

export interface HoldemShowdownEval {
  ranked: { member: HoldemPlayer; eval: NonNullable<ReturnType<typeof evaluate7>> }[];
  payouts: Map<number, number>;
  liability: HumanLiability;
  activeCount: number;
}

export interface HoldemHoleSwap {
  kind: "hole";
  robotUid: number;
  hole: number[];
}

export interface HoldemBoardSwap {
  kind: "board";
  /** Absolute deck indices for unrevealed board slots. */
  slots: number[];
  cards: number[];
}

export type HoldemLosePlan = HoldemHoleSwap | HoldemBoardSwap;

export interface HoldemLateWinPayload {
  plan: HoldemLosePlan | null;
}

function isHuman(player: Pick<HoldemPlayer, "bot">): boolean {
  return !player.bot;
}

function isBot(player: Pick<HoldemPlayer, "bot">): boolean {
  return Boolean(player.bot);
}

function participants(table: PlayingHoldemTable | HoldemTable): HoldemPlayer[] {
  const hand = table.hand;
  if (!hand) return [];
  return (hand.participants ||
    hand.statsPlayers ||
    table.members.filter((m) => m.hole?.length)) as HoldemPlayer[];
}

function livePlayers(table: PlayingHoldemTable | HoldemTable): HoldemPlayer[] {
  return participants(table).filter((p) => !p.folded && p.hole?.length);
}

/** Controllable robots: not folded, hole not force-shown. */
function controllableRobots(table: PlayingHoldemTable | HoldemTable): HoldemPlayer[] {
  return livePlayers(table).filter(
    (p) =>
      isBot(p) &&
      Array.isArray(p.hole) &&
      p.hole.length === 2 &&
      !(p.selectedShowCards && p.selectedShowCards.length === 2),
  );
}

export function hasShowdownHuman(table: PlayingHoldemTable | HoldemTable): boolean {
  return livePlayers(table).some(isHuman);
}

/** Deck indices that dealRemaining will expose as board cards. */
export function futureBoardSlots(hand: HoldemHand): number[] {
  let pos = hand.deckPos;
  let len = hand.board.length;
  const slots: number[] = [];
  if (len < 3) {
    pos += 1;
    while (len < 3) {
      slots.push(pos);
      pos += 1;
      len += 1;
    }
  }
  if (len < 4) {
    pos += 1;
    slots.push(pos);
    pos += 1;
    len += 1;
  }
  if (len < 5) {
    pos += 1;
    slots.push(pos);
  }
  return slots;
}

export function projectedBoard(hand: HoldemHand): number[] {
  const board = hand.board.slice();
  for (const slot of futureBoardSlots(hand)) {
    board.push(hand.deck[slot]!);
  }
  return board;
}

function rankOf(hole: readonly number[], board: readonly number[]) {
  return evaluate7([...hole, ...board])!;
}

export function evaluateHoldemShowdown(
  table: PlayingHoldemTable | HoldemTable,
  boardOverride?: readonly number[],
  holeOverrides?: ReadonlyMap<number, readonly number[]>,
): HoldemShowdownEval {
  const hand = table.hand!;
  const board = boardOverride ? boardOverride.slice() : projectedBoard(hand);
  const active = livePlayers(table);
  const ranked = active
    .map((m) => {
      const hole = holeOverrides?.get(m.uid) ?? m.hole;
      return { member: m, eval: rankOf(hole, board) };
    })
    .sort((a, b) => compareRank(b.eval, a.eval));
  const all = participants(table);
  const awards = awardPots(all, ranked, hand.bankerId, compareRank);
  let betScore = 0,
    payoutScore = 0;
  for (const p of all) {
    if (!isHuman(p)) continue;
    const payment = holdemSettlement(table, p, awards.payout.get(p.uid) || 0, hand.insurance, board[4]);
    betScore += p.totalBet + payment.bet;
    payoutScore += payment.payout;
  }
  return {
    ranked,
    payouts: awards.payout,
    liability: { betScore, payoutScore },
    activeCount: active.length,
  };
}

function usedCards(
  table: PlayingHoldemTable | HoldemTable,
  board: readonly number[],
  holeOverrides?: ReadonlyMap<number, readonly number[]>,
): Set<number> {
  const used = new Set<number>(board);
  for (const p of participants(table)) {
    const hole = holeOverrides?.get(p.uid) ?? p.hole;
    for (const c of hole) used.add(c);
  }
  return used;
}

function remainingCards(used: ReadonlySet<number>): number[] {
  return makeDeck().filter((c) => !used.has(c));
}

interface PlanQuality {
  payoutScore: number;
  robotWins: boolean;
}

/** At least one live bot is sole or tied for the strongest showdown hand. */
function robotIsTopOrTied(evaled: HoldemShowdownEval): boolean {
  if (!evaled.ranked.length) return false;
  const top = evaled.ranked[0]!.eval;
  return evaled.ranked.some(
    (row) => isBot(row.member) && compareRank(row.eval, top) === 0,
  );
}

function planQuality(evaled: HoldemShowdownEval): PlanQuality {
  return {
    payoutScore: evaled.liability.payoutScore,
    robotWins: robotIsTopOrTied(evaled),
  };
}

/** Lower payout first; then prefer plans where a robot is top / tied top. */
function isBetterPlan(candidate: PlanQuality, incumbent: PlanQuality): boolean {
  if (candidate.payoutScore !== incumbent.payoutScore) {
    return candidate.payoutScore < incumbent.payoutScore;
  }
  return candidate.robotWins && !incumbent.robotWins;
}

function botBeatsOrTiesHumans(
  hole: readonly number[],
  board: readonly number[],
  humans: readonly HoldemPlayer[],
): boolean {
  const robotRank = rankOf(hole, board);
  return humans.every((h) => compareRank(robotRank, rankOf(h.hole, board)) >= 0);
}

/**
 * Prefer a plan where a robot is sole/tied strongest and human payout is minimal.
 * Try every controllable robot hole; else rewrite unrevealed board slots.
 * Never mutates human holes or revealed board; heads-up without a live opponent
 * is rejected upstream (activeCount < 2).
 */
export function findHoldemLosePlan(
  table: PlayingHoldemTable | HoldemTable,
): HoldemLosePlan | null {
  const hand = table.hand;
  if (!hand) return null;
  const natural = evaluateHoldemShowdown(table);
  if (natural.activeCount < 2) return null;
  if (natural.liability.payoutScore <= natural.liability.betScore) return null;

  const board = projectedBoard(hand);
  const humans = livePlayers(table).filter(isHuman);
  if (!humans.length) return null;

  const naturalQuality = planQuality(natural);
  const robots = controllableRobots(table);
  if (robots.length) {
    const used = usedCards(table, hand.board);
    // Current projected future board cards stay reserved while searching holes.
    for (const slot of futureBoardSlots(hand)) used.add(hand.deck[slot]!);
    const pool = remainingCards(used);
    let best: HoldemHoleSwap | null = null;
    let bestQuality: PlanQuality = naturalQuality;
    for (const robot of robots) {
      for (let i = 0; i < pool.length - 1; i += 1) {
        for (let j = i + 1; j < pool.length; j += 1) {
          const hole = [pool[i]!, pool[j]!];
          if (!botBeatsOrTiesHumans(hole, board, humans)) continue;
          const overrides = new Map<number, readonly number[]>([[robot.uid, hole]]);
          const evaled = evaluateHoldemShowdown(table, board, overrides);
          const quality = planQuality(evaled);
          if (!isBetterPlan(quality, bestQuality)) continue;
          bestQuality = quality;
          best = { kind: "hole", robotUid: robot.uid, hole };
          if (bestQuality.payoutScore === 0 && bestQuality.robotWins) return best;
        }
      }
    }
    if (best) return best;
  }

  const slots = futureBoardSlots(hand);
  if (!slots.length) return null;
  const fixedBoard = hand.board.slice();
  const used = usedCards(table, fixedBoard);
  const pool = remainingCards(used);
  if (pool.length < slots.length) return null;

  let bestBoard: HoldemBoardSwap | null = null;
  let bestQuality: PlanQuality = naturalQuality;
  const sampleLimit = 4000;
  let tried = 0;

  const tryBoard = (cards: number[]) => {
    const full = fixedBoard.concat(cards);
    if (full.length !== 5) return;
    const evaled = evaluateHoldemShowdown(table, full);
    const quality = planQuality(evaled);
    // Prefer robot-top boards; still accept payout-only reductions when needed.
    if (!isBetterPlan(quality, bestQuality)) return;
    bestQuality = quality;
    bestBoard = { kind: "board", slots: slots.slice(), cards: cards.slice() };
  };

  if (slots.length === 1) {
    for (const card of pool) {
      tryBoard([card]);
      if (bestQuality.payoutScore === 0 && bestQuality.robotWins) break;
    }
  } else if (slots.length === 2) {
    for (let i = 0; i < pool.length - 1; i += 1) {
      for (let j = i + 1; j < pool.length; j += 1) {
        tryBoard([pool[i]!, pool[j]!]);
        if (
          (bestQuality.payoutScore === 0 && bestQuality.robotWins) ||
          ++tried >= sampleLimit
        ) {
          break;
        }
      }
      if (
        (bestQuality.payoutScore === 0 && bestQuality.robotWins) ||
        tried >= sampleLimit
      ) {
        break;
      }
    }
  } else {
    // Flop+turn+river still unrevealed: sample triples from the remaining pool.
    for (let i = 0; i < pool.length - 2 && tried < sampleLimit; i += 1) {
      for (let j = i + 1; j < pool.length - 1 && tried < sampleLimit; j += 1) {
        for (let k = j + 1; k < pool.length && tried < sampleLimit; k += 1) {
          tryBoard([pool[i]!, pool[j]!, pool[k]!]);
          tried += 1;
          if (bestQuality.payoutScore === 0 && bestQuality.robotWins) break;
        }
        if (bestQuality.payoutScore === 0 && bestQuality.robotWins) break;
      }
      if (bestQuality.payoutScore === 0 && bestQuality.robotWins) break;
    }
  }
  return bestBoard;
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  plan: HoldemLosePlan | null,
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload: { plan } satisfies HoldemLateWinPayload,
  };
}

function liabilityAfterPlan(
  table: PlayingHoldemTable | HoldemTable,
  plan: HoldemLosePlan,
): HumanLiability {
  if (plan.kind === "hole") {
    return evaluateHoldemShowdown(
      table,
      undefined,
      new Map([[plan.robotUid, plan.hole]]),
    ).liability;
  }
  const board = table.hand!.board.concat(plan.cards);
  return evaluateHoldemShowdown(table, board).liability;
}

export function buildHoldemLateWinCandidates(
  table: PlayingHoldemTable | HoldemTable,
): ControlCandidate[] {
  const natural = evaluateHoldemShowdown(table);
  const naturalCandidate = candidateOf("natural", "NATURAL", natural.liability, null);
  if (natural.activeCount < 2) return [naturalCandidate];
  if (natural.liability.payoutScore <= natural.liability.betScore) return [naturalCandidate];
  const plan = findHoldemLosePlan(table);
  if (!plan) return [naturalCandidate];
  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", liabilityAfterPlan(table, plan), plan),
  ];
}

export function applyHoldemLateWinDecision(
  table: PlayingHoldemTable | HoldemTable,
  decision: ControlDecision,
): boolean {
  if (decision.selectedCandidateId === "natural") return false;
  const payload = decision.candidate.payload as HoldemLateWinPayload | undefined;
  const plan = payload?.plan;
  if (!plan || !table.hand) return false;
  if (plan.kind === "hole") {
    const robot = participants(table).find((p) => p.uid === plan.robotUid);
    if (!robot || robot.folded || robot.selectedShowCards?.length === 2) return false;
    robot.hole = plan.hole.slice();
    return true;
  }
  const hand = table.hand;
  if (plan.slots.length !== plan.cards.length) return false;
  // Only rewrite unrevealed deck slots; revealed board stays intact.
  for (let i = 0; i < plan.slots.length; i += 1) {
    const slot = plan.slots[i]!;
    const next = plan.cards[i]!;
    const previous = hand.deck[slot]!;
    if (previous === next) continue;
    const swapAt = hand.deck.indexOf(next, hand.deckPos);
    if (swapAt < 0) {
      // Card may sit before deckPos as a burn; search whole unused tail.
      const alt = hand.deck.findIndex(
        (c, idx) => c === next && idx !== slot && !hand.board.includes(c),
      );
      if (alt < 0) return false;
      hand.deck[alt] = previous;
    } else {
      hand.deck[swapAt] = previous;
    }
    hand.deck[slot] = next;
  }
  return true;
}

function controlRoute(table: HoldemTable): {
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

function seatFinanceRound(table: HoldemTable): { inning: number } {
  const inning = Number(table.currentInning);
  const holder = table as HoldemTable & { lotteryRound?: { inning: number } };
  if (!holder.lotteryRound || holder.lotteryRound.inning !== inning) {
    holder.lotteryRound = { inning };
  }
  return holder.lotteryRound;
}

function primaryHuman(table: PlayingHoldemTable | HoldemTable): HoldemPlayer | undefined {
  return livePlayers(table).find(isHuman) || participants(table).find(isHuman);
}

function humanSession(
  table: HoldemTable,
  io?: HoldemIO & {
    sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean };
  },
) {
  const human = primaryHuman(table);
  if (!human) return undefined;
  return io?.sessionFor?.(human.uid) || {
    userId: human.uid,
    currency: "CNY",
    bot: false,
  };
}

export async function selectHoldemLateWin(
  io: HoldemIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
    sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean };
  },
  table: PlayingHoldemTable | HoldemTable,
): Promise<ControlDecision | null> {
  if (!hasShowdownHuman(table)) return null;
  const route = controlRoute(table);
  if (!route) {
    io.log?.warn?.(
      "Holdem late-win control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return null;
  const controller = wallet.lotteryFor?.(table as never);
  if (!controller?.getPoolControlDecision) return null;

  const candidates = buildHoldemLateWinCandidates(table);
  const natural = candidates.find((c) => c.id === "natural")!;
  const lose = candidates.find((c) => c.id === "lose") || null;
  if (!lose) return null;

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
  return decideLateWin({
    finance,
    requestId: randomUUID(),
    roundId: identity.roundId || `gg-${table.roomId}-${table.currentInning}`,
    gameId: route.gameId,
    agent: route.agent,
    level: route.level,
    currencyType: human?.currency || "CNY",
    userId: Number(human?.userId) || 0,
    natural,
    lose,
    preferredMode: "NATURAL",
    roomId: table.roomId,
    roomType: table.roomType,
    tableId: table.roomId,
  });
}

/**
 * Camp human net = Σ(net payouts − stakes including premiums). System owes when positive.
 * Controllability is camp-total, not per-human must-lose.
 */
export function humanNetWin(table: PlayingHoldemTable | HoldemTable): number {
  const { liability } = evaluateHoldemShowdown(table);
  return liability.payoutScore - liability.betScore;
}

export function buildHoldemPrepayItems(
  table: PlayingHoldemTable | HoldemTable,
  io?: HoldemIO & {
    sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean };
  },
): FinanceSettlementInput[] {
  const board = projectedBoard(table.hand!);
  const evaled = evaluateHoldemShowdown(table, board);
  const books = (
    table.hand as { lotterySeatBooks?: Map<number, { session?: FinanceSettlementInput["session"] }> } | null | undefined
  )?.lotterySeatBooks;
  const items: FinanceSettlementInput[] = [];
  for (const player of participants(table)) {
    if (!isHuman(player)) continue;
    const book = books?.get(Number(player.uid));
    const session =
      book?.session ||
      io?.sessionFor?.(player.uid) ||
      ({ userId: player.uid, currency: "CNY", bot: false } as FinanceSettlementInput["session"]);
    const payment = holdemSettlement(
      table, player, evaled.payouts.get(player.uid) || 0, table.hand?.insurance, board[4],
    );
    items.push({ session, payout: payment.payout, pump: payment.tax });
  }
  return items;
}

export function forceHoldemHumanLose(
  io: HoldemIO & { log?: { error?(...args: unknown[]): void } },
  table: PlayingHoldemTable | HoldemTable,
): void {
  const lose = buildHoldemLateWinCandidates(table).find((c) => c.id === "lose");
  if (lose) {
    applyHoldemLateWinDecision(table, decisionFromLoseCandidate(lose));
    if (humanNetWin(table) <= 0) return;
  }
  io.log?.error?.(
    "Holdem PrePay failed; no unrevealed hole/board plan, keeping natural (no net cap)",
    table.roomId,
  );
}

/**
 * Product sequence: PrePay natural first → on failure rewrite unrevealed holes/board
 * → settle commits fair once.
 */
export async function ensureHoldemReservedOrForceLose(
  io: HoldemIO & {
    wallet?: unknown;
    log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
    sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean };
  },
  table: PlayingHoldemTable | HoldemTable,
): Promise<void> {
  const hand = table.hand;
  if (!hand || !hasShowdownHuman(table)) return;
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return;
  if (!wallet.awaitReserveLottery && !wallet.reserveLottery) return;
  if (humanNetWin(table) <= 0) return;

  const items = buildHoldemPrepayItems(table, io);
  if (!items.length) return;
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
      forceHoldemHumanLose(io, table);
    },
    log: io.log,
    context: "Holdem PrePay failed once; forcing PLAYER_LOSE without retry",
  });
}

const DEAL_RESHUFFLE_ATTEMPTS = 40;
/** Soft wall so beginHand never stalls the hole-card push on the event loop. */
const DEAL_RESHUFFLE_BUDGET_MS = 40;

/** Deal 2 hole cards to every participant from `deck` (same order as beginHand). */
export function dealHoldemInitialHoles(
  table: PlayingHoldemTable | HoldemTable,
  deck: number[],
): void {
  const hand = table.hand;
  if (!hand) return;
  hand.deck = deck.slice();
  hand.deckPos = 0;
  hand.board = [];
  for (const p of participants(table)) {
    p.hole = [hand.deck[hand.deckPos]!, hand.deck[hand.deckPos + 1]!];
    hand.deckPos += 2;
  }
}

/**
 * Deal-time proof: natural already not payable, or a lose plan can bring
 * human payout ≤ committed bets without touching human holes / revealed board.
 */
export function canForceHoldemHumanLose(table: PlayingHoldemTable | HoldemTable): boolean {
  if (!hasShowdownHuman(table)) return true;
  if (!controllableRobots(table).length && !table.hand) return true;
  try {
    const natural = evaluateHoldemShowdown(table);
    if (natural.liability.payoutScore <= natural.liability.betScore) return true;
    if (!controllableRobots(table).length && futureBoardSlots(table.hand!).length === 0) {
      return false;
    }
    const plan = findHoldemLosePlan(table);
    if (!plan) return false;
    const after = liabilityAfterPlan(table, plan);
    return after.payoutScore <= after.betScore;
  } catch {
    // Never block dealing on a control probe failure.
    return true;
  }
}

/**
 * Opening multi-try only when a live human is in the hand.
 * All-bot tables skip this and deal the natural shoe immediately.
 * Must finish quickly and never throw — callers push hole cards right after.
 */
export function ensureHoldemDealControllable(
  io: HoldemIO & { log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void } },
  table: PlayingHoldemTable | HoldemTable,
  attempts = DEAL_RESHUFFLE_ATTEMPTS,
  rng: () => number = Math.random,
  budgetMs = DEAL_RESHUFFLE_BUDGET_MS,
): void {
  // Pure robot table: no pool liability to a human — deal without reshuffle search.
  if (!table.hand || !hasShowdownHuman(table)) return;
  if (!controllableRobots(table).length) return;
  const started = Date.now();
  try {
    if (canForceHoldemHumanLose(table)) return;
    for (let n = 0; n < attempts; n += 1) {
      if (Date.now() - started >= budgetMs) {
        io.log?.warn?.(
          "Holdem deal control budget exhausted; dealing last shoe",
          table.roomId,
          budgetMs,
          n,
        );
        return;
      }
      const deck = shuffle(makeDeck(), rng, table.hand.cutCardIndex);
      dealHoldemInitialHoles(table, deck);
      if (canForceHoldemHumanLose(table)) return;
    }
    io.log?.warn?.(
      "Holdem deal not controllable after reshuffles; later PrePay fail may only log",
      table.roomId,
    );
  } catch (error) {
    io.log?.error?.(
      "Holdem deal control failed; keeping current holes so DEAL_DI can proceed",
      table.roomId,
      error,
    );
  }
}

// Mid-street remaining-deck reshuffle intentionally omitted: opening fair
// (persist:false after hole deal) must stay aligned with the natural shoe until
// settle forceLose + commitFinalFairHand(replace). Street control is only via
// unrevealed hole/board rewrites at PrePay fail, not mid-hand reshuffles.
