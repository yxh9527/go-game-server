import { randomUUID } from "node:crypto";
import { makeDeck, shuffle } from "../../cards/deck";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import type { AuthorityRound, FinanceSettlementInput } from "../../../wallet/types";
import { usesLottery } from "../../hundred/finance";
import { compareHands, evaluate } from "../../../games/sgay/hand";
import { payouts } from "../../../games/sgay/scoring";
import type { SgayIO, SgayPlayer, SgayTable } from "../../../games/sgay/types";
import { ensureReservedOrForceLose, decisionFromLoseCandidate } from "../hundred/prepay-force-lose";
import { selectControlCandidate } from "../orchestrator";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";
import type { HumanLiability } from "./zjh-control";
import { buildSeatPrepayOutcome } from "./prepay-outcome";

export interface SgayRobotUpgrade {
  robotUid: number;
  hole: number[];
}

export interface SgayControlPayload {
  upgrade: SgayRobotUpgrade | null;
}

export interface SgayShowdownEval {
  scores: Map<number, number>;
  liability: HumanLiability;
}

function players(table: SgayTable): SgayPlayer[] {
  return table.hand?.players || [];
}

function isHuman(player: Pick<SgayPlayer, "bot">): boolean {
  return !player.bot;
}

function isBot(player: Pick<SgayPlayer, "bot">): boolean {
  return Boolean(player.bot);
}

function handRules(table: SgayTable) {
  return table.hand?.rules || table.roomRules;
}

/** Controllable robots: hole complete and not yet publicly shown. */
export function controllableRobots(table: SgayTable): SgayPlayer[] {
  return players(table).filter(
    (p) => isBot(p) && Array.isArray(p.hole) && p.hole.length === 3 && !p.shown,
  );
}

export function hasLiveHuman(table: SgayTable): boolean {
  return players(table).some(isHuman);
}

function primaryHuman(table: SgayTable): SgayPlayer | undefined {
  return players(table).find(isHuman);
}

export function remainingDeckCards(table: SgayTable): number[] {
  const used = new Set(players(table).flatMap((p) => (Array.isArray(p.hole) ? p.hole : [])));
  return makeDeck().filter((card) => !used.has(card));
}

/** Same openingPoint and score rules as `games/sgay/engine.settle`. */
export function computeSgayPayouts(table: SgayTable): Map<number, number> {
  const hand = table.hand;
  const scores = new Map<number, number>(players(table).map((p) => [p.uid, 0]));
  if (!hand || players(table).some((p) => p.bet === null)) return scores;
  const r = handRules(table);
  const balances = players(table).map((p) => ({
    uid: p.uid,
    pos: p.pos,
    bet: p.bet as number,
    openingPoint: p.member.point + (p.bet as number),
    result: p.result,
  }));
  for (const payout of payouts(balances, r.ante, r.taxPercent, r.maxTax)) {
    scores.set(payout.uid, payout.score);
  }
  return scores;
}

export function humanLiability(
  human: SgayPlayer,
  score: number,
): HumanLiability {
  const betScore = human.bet ?? 0;
  return {
    betScore,
    payoutScore: betScore + Math.max(0, score),
  };
}

function campLiability(table: SgayTable, scores?: Map<number, number>): HumanLiability {
  const resolved = scores || computeSgayPayouts(table);
  let betScore = 0;
  let payoutScore = 0;
  for (const player of players(table)) {
    if (!isHuman(player)) continue;
    const row = humanLiability(player, resolved.get(player.uid) || 0);
    betScore += row.betScore;
    payoutScore += row.payoutScore;
  }
  return { betScore, payoutScore };
}

function strongestHuman(table: SgayTable): SgayPlayer | undefined {
  const humans = players(table).filter(
    (p) => isHuman(p) && Array.isArray(p.hole) && p.hole.length === 3 && p.result,
  );
  if (!humans.length) return undefined;
  let best = humans[0]!;
  for (const other of humans.slice(1)) {
    if (compareHands(other.result, best.result) > 0) best = other;
  }
  return best;
}

export function evaluateSgayShowdown(table: SgayTable): SgayShowdownEval {
  const scores = computeSgayPayouts(table);
  return {
    scores,
    liability: campLiability(table, scores),
  };
}

function findStrongerHole(
  remaining: readonly number[],
  humanResult: ReturnType<typeof evaluate>,
): number[] | null {
  const n = remaining.length;
  if (n < 3) return null;
  for (let i = 0; i < n - 2; i += 1) {
    for (let j = i + 1; j < n - 1; j += 1) {
      for (let k = j + 1; k < n; k += 1) {
        const hole = [remaining[i]!, remaining[j]!, remaining[k]!];
        if (compareHands(evaluate(hole), humanResult) > 0) return hole;
      }
    }
  }
  return null;
}

function withUpgrade(table: SgayTable, upgrade: SgayRobotUpgrade, run: () => void): void {
  const robot = players(table).find((p) => p.uid === upgrade.robotUid);
  if (!robot) return;
  const previousHole = robot.hole.slice();
  const previousResult = robot.result;
  robot.hole = upgrade.hole.slice();
  robot.result = evaluate(robot.hole);
  try {
    run();
  } finally {
    robot.hole = previousHole;
    robot.result = previousResult;
  }
}

/**
 * When the human camp net is positive, upgrade the weakest unshown robot with
 * three remaining cards that beat the strongest human. Never mutates human
 * holes or already-shown robots.
 */
export function findSgayRobotUpgrade(table: SgayTable): SgayRobotUpgrade | null {
  const focus = strongestHuman(table);
  if (!focus || focus.bet === null) return null;
  if (humanNetScore(table) <= 0) return null;

  const robots = controllableRobots(table);
  if (!robots.length) return null;
  let target = robots[0]!;
  for (const robot of robots.slice(1)) {
    if (compareHands(robot.result, target.result) < 0) target = robot;
  }

  const stronger = findStrongerHole(remainingDeckCards(table), focus.result);
  if (!stronger) return null;
  return { robotUid: target.uid, hole: stronger };
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  upgrade: SgayRobotUpgrade | null,
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload: { upgrade } satisfies SgayControlPayload,
  };
}

function liabilityAfterUpgrade(table: SgayTable, upgrade: SgayRobotUpgrade): HumanLiability {
  let liability = evaluateSgayShowdown(table).liability;
  withUpgrade(table, upgrade, () => {
    liability = campLiability(table);
  });
  return liability;
}

export function buildSgayCandidates(table: SgayTable): ControlCandidate[] {
  const natural = evaluateSgayShowdown(table);
  const naturalCandidate = candidateOf("natural", "NATURAL", natural.liability, null);
  if (!hasLiveHuman(table)) return [naturalCandidate];
  if (humanNetScore(table, natural.scores) <= 0) return [naturalCandidate];
  const upgrade = findSgayRobotUpgrade(table);
  if (!upgrade) return [naturalCandidate];
  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", liabilityAfterUpgrade(table, upgrade), upgrade),
  ];
}

export function applySgayDecision(table: SgayTable, decision: ControlDecision): boolean {
  if (decision.selectedCandidateId === "natural") return false;
  const payload = decision.candidate.payload as SgayControlPayload | undefined;
  const upgrade = payload?.upgrade;
  if (!upgrade) return false;
  const robot = players(table).find((p) => p.uid === upgrade.robotUid);
  if (!robot || robot.shown || !isBot(robot)) return false;
  robot.hole = upgrade.hole.slice();
  robot.result = evaluate(robot.hole);
  return true;
}

function controlRoute(table: SgayTable): {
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

function seatFinanceRound(table: SgayTable): { inning: number } {
  const inning = Number(table.currentInning);
  const holder = table as SgayTable & { lotteryRound?: { inning: number } };
  if (!holder.lotteryRound || holder.lotteryRound.inning !== inning) {
    holder.lotteryRound = { inning };
  }
  return holder.lotteryRound;
}

function humanSession(table: SgayTable, io?: SgayIO) {
  const human = primaryHuman(table);
  if (!human) return undefined;
  return io?.sessionFor?.(human.uid) || {
    userId: human.uid,
    currency: "CNY",
    bot: false,
  };
}

export async function selectSgayControl(
  io: SgayIO,
  table: SgayTable,
): Promise<ControlDecision | null> {
  if (!hasLiveHuman(table)) return null;
  const route = controlRoute(table);
  if (!route) {
    io.log?.warn?.(
      "Sgay pool control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return null;
  const controller = wallet.lotteryFor?.(table as never);
  if (!controller?.getPoolControlDecision) return null;

  const candidates = buildSgayCandidates(table);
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
      currencyType: human?.currency || "CNY",
      userId: Number(human?.userId) || 0,
      candidates,
      preferredMode: "NATURAL",
      roomId: table.roomId,
      roomType: table.roomType,
      tableId: table.roomId,
    },
  );
}

/** Camp human net (all non-bot seats). Controllability uses this total. */
export function humanNetScore(table: SgayTable, scores?: Map<number, number>): number {
  const resolved = scores || computeSgayPayouts(table);
  let total = 0;
  for (const player of players(table)) {
    if (!isHuman(player)) continue;
    total += resolved.get(player.uid) || 0;
  }
  return total;
}

export function buildSgayPrepayItems(
  table: SgayTable,
  io?: SgayIO,
  scores?: Map<number, number>,
): FinanceSettlementInput[] {
  const resolved = scores || computeSgayPayouts(table);
  const books = (
    table.hand as { lotterySeatBooks?: Map<number, { session?: FinanceSettlementInput["session"] }> } | null | undefined
  )?.lotterySeatBooks;
  const items: FinanceSettlementInput[] = [];
  for (const player of players(table)) {
    if (!isHuman(player)) continue;
    const book = books?.get(Number(player.uid));
    const session =
      book?.session ||
      io?.sessionFor?.(player.uid) ||
      ({ userId: player.uid, currency: "CNY", bot: false } as FinanceSettlementInput["session"]);
    const score = resolved.get(player.uid) || 0;
    items.push({
      session,
      payout: humanLiability(player, score).payoutScore,
    });
  }
  return items;
}

const DEAL_RESHUFFLE_ATTEMPTS = 40;

/** Deal 3 hole cards to every seated player from `deck` (same order as beginHand). */
export function dealSgayInitialHoles(table: SgayTable, deck: number[]): void {
  const hand = table.hand;
  if (!hand) return;
  hand.deck = deck.slice();
  const list = players(table);
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i]!;
    p.hole = deck.slice(i * 3, i * 3 + 3);
    p.result = evaluate(p.hole);
  }
}

/**
 * Deal-time (bets may be unset): some bot already beats the strongest human,
 * or remaining shoe can upgrade one — camp proxy before bets are set.
 */
export function isSgayDealControllable(table: SgayTable): boolean {
  const human = strongestHuman(table);
  if (!human) return true;
  const bots = players(table).filter(
    (p) => isBot(p) && Array.isArray(p.hole) && p.hole.length === 3 && p.result,
  );
  if (!bots.length) return true;
  if (bots.some((bot) => compareHands(bot.result, human.result) > 0)) return true;
  return findStrongerHole(remainingDeckCards(table), human.result) != null;
}

/**
 * After deal/evaluate, before beginHandStats: each retry rebuilds + shuffles a full
 * deck and redeals every seat. Exhaust → warn only; keep last deal.
 */
/** Skip when no live human — all-bot tables deal the natural shoe immediately. */
export function ensureSgayDealControllable(
  io: SgayIO,
  table: SgayTable,
  attempts = DEAL_RESHUFFLE_ATTEMPTS,
  rng: () => number = Math.random,
): void {
  if (!table.hand || !hasLiveHuman(table)) return;
  if (!players(table).some(isBot)) return;
  if (isSgayDealControllable(table)) return;
  for (let n = 0; n < attempts; n += 1) {
    const deck = shuffle(makeDeck(), rng, table.hand.cutCardIndex);
    dealSgayInitialHoles(table, deck);
    if (isSgayDealControllable(table)) return;
  }
  io.log?.warn?.(
    "Sgay deal not controllable after reshuffles; later PrePay fail may only log",
    table.roomId,
  );
}

function forceSgayHumanLose(io: SgayIO, table: SgayTable): void {
  const lose = buildSgayCandidates(table).find((c) => c.id === "lose");
  if (lose) {
    applySgayDecision(table, decisionFromLoseCandidate(lose));
    if (humanNetScore(table) <= 0) return;
  }
  io.log?.error?.(
    "Sgay PrePay failed; no unshown robot upgrade, keeping natural (no net cap)",
    table.roomId,
  );
}

/**
 * Sequence (product): PrePay natural first → on failure upgrade unshown bots
 * → settle commits fair once. Do not control/break before PrePay.
 */
export async function ensureSgayReservedOrForceLose(
  io: SgayIO,
  table: SgayTable,
): Promise<void> {
  const hand = table.hand;
  if (!hand || !hasLiveHuman(table)) return;
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return;
  if (!wallet.awaitReserveLottery && !wallet.reserveLottery) return;

  const scores = computeSgayPayouts(table);
  if (humanNetScore(table, scores) <= 0) return;

  const items = buildSgayPrepayItems(table, io, scores);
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
      forceSgayHumanLose(io, table);
    },
    log: io.log,
    context: "Sgay PrePay failed once; forcing PLAYER_LOSE without retry",
  });
}
