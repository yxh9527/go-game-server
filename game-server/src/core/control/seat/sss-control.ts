import { randomUUID } from "node:crypto";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import type { AuthorityRound, FinanceSettlementInput } from "../../../wallet/types";
import { usesLottery } from "../../hundred/finance";
import { comparison } from "../../../games/sss/comparison";
import * as handLogic from "../../../games/sss/hand";
import * as robot from "../../../games/sss/robot";
import type { Arrangement, HandResult } from "../../../games/sss/hand";
import type { SssIO, SssPlayer, SssTable } from "../../../games/sss/types";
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

const SAMPLE_TRIES = 24;
const ARRANGE_LIMIT = 4;

export interface SssRobotUpgrade {
  robotUid: number;
  hole: number[];
  front: number[];
  middle: number[];
  back: number[];
  result: HandResult;
  options: Arrangement[];
}

export interface SssControlPayload {
  upgrades: SssRobotUpgrade[];
}

export interface SssShowdownEval {
  scores: Map<number, number>;
  liability: HumanLiability;
}

function players(table: SssTable): SssPlayer[] {
  return table.hand?.players || [];
}

function isHuman(player: Pick<SssPlayer, "bot">): boolean {
  return !player.bot;
}

function isBot(player: Pick<SssPlayer, "bot">): boolean {
  return Boolean(player.bot);
}

export function hasLiveHuman(table: SssTable): boolean {
  return players(table).some(isHuman);
}

function primaryHuman(table: SssTable): SssPlayer | undefined {
  return players(table).find(isHuman);
}

/** Controllable robots: full 13-card hole, hand not yet settled (cards still private). */
export function controllableRobots(table: SssTable): SssPlayer[] {
  const hand = table.hand;
  if (!hand || hand.settled) return [];
  return players(table).filter(
    (p) => isBot(p) && Array.isArray(p.hole) && p.hole.length === 13,
  );
}

/** Multiset of cards not held by `excludeUid` (other seats' holes removed from the dealt shoe). */
export function remainingDeckCards(table: SssTable, excludeUid?: number): number[] {
  const hand = table.hand;
  if (!hand?.deck?.length) return [];
  const used = new Map<number, number>();
  for (const p of players(table)) {
    if (excludeUid != null && p.uid === excludeUid) continue;
    for (const card of p.hole || []) used.set(card, (used.get(card) || 0) + 1);
  }
  const available: number[] = [];
  for (const card of hand.deck) {
    const n = used.get(card) || 0;
    if (n > 0) used.set(card, n - 1);
    else available.push(card);
  }
  return available;
}

export function humanStake(table: SssTable): number {
  const n = Math.max(1, players(table).length);
  return Math.max(1, table.ante * n);
}

export function humanLiability(table: SssTable, score: number): HumanLiability {
  const betScore = humanStake(table);
  // SEAT_NET PrePay reserves system net payout = human net win, not stake+win.
  return {
    betScore,
    payoutScore: Math.max(0, score),
  };
}

export function computeSssPayouts(table: SssTable): Map<number, number> {
  const hand = table.hand;
  const scores = new Map<number, number>(players(table).map((p) => [p.uid, 0]));
  if (!hand || players(table).some((p) => !p.result)) return scores;
  const result = comparison({
    ante: table.ante,
    hand: {
      players: players(table).map((p) => ({
        uid: p.uid,
        openingPoint: p.openingPoint,
        result: p.result!,
      })),
    },
  });
  for (const [uid, score] of Object.entries(result.scoreMap)) {
    scores.set(Number(uid), score);
  }
  return scores;
}

export function evaluateSssShowdown(table: SssTable): SssShowdownEval {
  const scores = computeSssPayouts(table);
  const human = primaryHuman(table);
  if (!human) {
    return { scores, liability: { betScore: 0, payoutScore: 0 } };
  }
  return {
    scores,
    liability: humanLiability(table, scores.get(human.uid) || 0),
  };
}

function sampleHole(pool: readonly number[], random: () => number): number[] | null {
  if (pool.length < 13) return null;
  const copy = pool.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy.slice(0, 13);
}

function buildUpgrade(
  bot: SssPlayer,
  hole: readonly number[],
  random: () => number,
): SssRobotUpgrade | null {
  const options = handLogic.arrange(hole, ARRANGE_LIMIT);
  if (!options.length) return null;
  const chosen = robot.choose(options, random, null);
  if (!chosen) return null;
  if (!handLogic.validArrangement(hole, chosen.front, chosen.middle, chosen.back)) return null;
  return {
    robotUid: bot.uid,
    hole: hole.slice(),
    front: chosen.front.slice(),
    middle: chosen.middle.slice(),
    back: chosen.back.slice(),
    result: handLogic.evaluate(chosen.front, chosen.middle, chosen.back),
    options,
  };
}

type Snapshot = {
  hole: number[];
  options: Arrangement[];
  front?: number[];
  middle?: number[];
  back?: number[];
  result: HandResult | null;
};

function capture(player: SssPlayer): Snapshot {
  return {
    hole: player.hole.slice(),
    options: player.options.slice(),
    front: player.front?.slice(),
    middle: player.middle?.slice(),
    back: player.back?.slice(),
    result: player.result,
  };
}

function restore(player: SssPlayer, snap: Snapshot): void {
  player.hole = snap.hole;
  player.options = snap.options;
  player.front = snap.front;
  player.middle = snap.middle;
  player.back = snap.back;
  player.result = snap.result;
}

function applyUpgradeLocal(player: SssPlayer, upgrade: SssRobotUpgrade): void {
  player.hole = upgrade.hole.slice();
  player.options = upgrade.options.slice();
  player.front = upgrade.front.slice();
  player.middle = upgrade.middle.slice();
  player.back = upgrade.back.slice();
  player.result = upgrade.result;
}

function withUpgrades(table: SssTable, upgrades: readonly SssRobotUpgrade[], run: () => void): void {
  const snaps: { player: SssPlayer; snap: Snapshot }[] = [];
  for (const upgrade of upgrades) {
    const player = players(table).find((p) => p.uid === upgrade.robotUid);
    if (!player || !isBot(player)) continue;
    snaps.push({ player, snap: capture(player) });
    applyUpgradeLocal(player, upgrade);
  }
  try {
    run();
  } finally {
    for (const { player, snap } of snaps) restore(player, snap);
  }
}

/**
 * Sample replacement 13-card bot hands from the remaining shoe so the live
 * human's net score is minimized (prefer ≤ 0). Never mutates human holes.
 */
export function findSssRobotUpgrades(
  table: SssTable,
  random: () => number = Math.random,
): SssRobotUpgrade[] {
  const human = primaryHuman(table);
  if (!human || !human.result) return [];
  const naturalScore = computeSssPayouts(table).get(human.uid) || 0;
  if (naturalScore <= 0) return [];

  const robots = controllableRobots(table);
  if (!robots.length) return [];

  let best: { upgrades: SssRobotUpgrade[]; score: number } = {
    upgrades: [],
    score: naturalScore,
  };

  // Greedy: improve one bot at a time using the current best baseline.
  const applied: SssRobotUpgrade[] = [];
  for (const bot of robots) {
    const baseline = best.score;
    let localBest: { upgrade: SssRobotUpgrade; score: number } | null = null;
    const poolFor = () => {
      // Exclude cards held by humans and by bots not being replaced / already upgraded.
      const exclude = new Set<number>([bot.uid, ...applied.map((u) => u.robotUid)]);
      const used = new Map<number, number>();
      for (const p of players(table)) {
        if (exclude.has(p.uid)) continue;
        const hole =
          applied.find((u) => u.robotUid === p.uid)?.hole || p.hole || [];
        for (const card of hole) used.set(card, (used.get(card) || 0) + 1);
      }
      const available: number[] = [];
      for (const card of table.hand!.deck) {
        const n = used.get(card) || 0;
        if (n > 0) used.set(card, n - 1);
        else available.push(card);
      }
      return available;
    };

    for (let t = 0; t < SAMPLE_TRIES; t += 1) {
      const hole = sampleHole(poolFor(), random);
      if (!hole) break;
      const upgrade = buildUpgrade(bot, hole, random);
      if (!upgrade) continue;
      let score = baseline;
      withUpgrades(table, [...applied, upgrade], () => {
        score = computeSssPayouts(table).get(human.uid) || 0;
      });
      if (!localBest || score < localBest.score) localBest = { upgrade, score };
      if (score <= 0) break;
    }

    if (localBest && localBest.score < baseline) {
      applied.push(localBest.upgrade);
      best = { upgrades: applied.slice(), score: localBest.score };
      if (best.score <= 0) break;
    }
  }

  return best.upgrades;
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  upgrades: SssRobotUpgrade[],
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload: { upgrades } satisfies SssControlPayload,
  };
}

function liabilityAfterUpgrades(
  table: SssTable,
  upgrades: readonly SssRobotUpgrade[],
): HumanLiability {
  const human = primaryHuman(table);
  if (!human) return evaluateSssShowdown(table).liability;
  let liability = evaluateSssShowdown(table).liability;
  withUpgrades(table, upgrades, () => {
    liability = humanLiability(table, computeSssPayouts(table).get(human.uid) || 0);
  });
  return liability;
}

export function buildSssCandidates(table: SssTable): ControlCandidate[] {
  const natural = evaluateSssShowdown(table);
  const naturalCandidate = candidateOf("natural", "NATURAL", natural.liability, []);
  const human = primaryHuman(table);
  if (!human) return [naturalCandidate];
  const humanScore = natural.scores.get(human.uid) || 0;
  if (humanScore <= 0) return [naturalCandidate];
  const upgrades = findSssRobotUpgrades(table);
  if (!upgrades.length) return [naturalCandidate];
  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", liabilityAfterUpgrades(table, upgrades), upgrades),
  ];
}

export function applySssDecision(table: SssTable, decision: ControlDecision): boolean {
  if (decision.selectedCandidateId === "natural") return false;
  const payload = decision.candidate.payload as SssControlPayload | undefined;
  const upgrades = payload?.upgrades;
  if (!upgrades?.length || table.hand?.settled) return false;
  let changed = false;
  for (const upgrade of upgrades) {
    const robotPlayer = players(table).find((p) => p.uid === upgrade.robotUid);
    if (!robotPlayer || !isBot(robotPlayer)) continue;
    applyUpgradeLocal(robotPlayer, upgrade);
    changed = true;
  }
  return changed;
}

function controlRoute(table: SssTable): {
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

function seatFinanceRound(table: SssTable): { inning: number } {
  const inning = Number(table.currentInning);
  const holder = table as SssTable & { lotteryRound?: { inning: number } };
  if (!holder.lotteryRound || holder.lotteryRound.inning !== inning) {
    holder.lotteryRound = { inning };
  }
  return holder.lotteryRound;
}

function humanSession(table: SssTable, io?: SssIO) {
  const human = primaryHuman(table);
  if (!human) return undefined;
  return io?.sessionFor?.(human.uid) || {
    userId: human.uid,
    currency: "CNY",
    bot: false,
  };
}

export async function selectSssControl(
  io: SssIO,
  table: SssTable,
): Promise<ControlDecision | null> {
  if (!hasLiveHuman(table)) return null;
  const route = controlRoute(table);
  if (!route) {
    io.log?.warn?.(
      "Sss pool control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return null;
  const controller = wallet.lotteryFor?.(table as never);
  if (!controller?.getPoolControlDecision) return null;

  const candidates = buildSssCandidates(table);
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

export function humanNetScore(table: SssTable, scores?: Map<number, number>): number {
  const resolved = scores || computeSssPayouts(table);
  let total = 0;
  for (const player of players(table)) {
    if (!isHuman(player)) continue;
    total += resolved.get(player.uid) || 0;
  }
  return total;
}

/** PrePay items: every registered human, payout aligned with humanLiability. */
export function buildSssPrepayItems(
  table: SssTable,
  io?: SssIO,
  scores?: Map<number, number>,
): FinanceSettlementInput[] {
  const resolved = scores || computeSssPayouts(table);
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
      payout: humanLiability(table, score).payoutScore,
    });
  }
  return items;
}

const DEAL_REDRAW_ATTEMPTS = 40;

function shuffleInPlace(cards: number[]): void {
  for (let i = cards.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = cards[i]!;
    cards[i] = cards[j]!;
    cards[j] = tmp;
  }
}

function syncSssDeck(table: SssTable): void {
  const hand = table.hand;
  if (!hand) return;
  const holes = players(table).flatMap((p) => (Array.isArray(p.hole) ? p.hole : []));
  const used = new Map<number, number>();
  for (const card of holes) used.set(card, (used.get(card) || 0) + 1);
  const rest: number[] = [];
  for (const card of handLogic.deckFor(table.playMode)) {
    const n = used.get(card) || 0;
    if (n > 0) used.set(card, n - 1);
    else rest.push(card);
  }
  shuffleInPlace(rest);
  hand.deck = holes.concat(rest);
}

function withProvisionalArrangements(table: SssTable, run: () => boolean): boolean {
  const snaps: { player: SssPlayer; snap: Snapshot }[] = [];
  for (const player of players(table)) {
    snaps.push({ player, snap: capture(player) });
    if (player.result) continue;
    const plan = player.options[0];
    if (!plan) continue;
    player.front = plan.front.slice();
    player.middle = plan.middle.slice();
    player.back = plan.back.slice();
    player.result = handLogic.evaluate(plan.front, plan.middle, plan.back);
  }
  try {
    return run();
  } finally {
    for (const { player, snap } of snaps) restore(player, snap);
  }
}

/** Deal-time: human already ≤0 under provisional arrange, or bot upgrades can force ≤0. */
export function isSssDealControllable(
  table: SssTable,
  random: () => number = Math.random,
): boolean {
  if (!hasLiveHuman(table)) return true;
  if (!controllableRobots(table).length) return true;
  return withProvisionalArrangements(table, () => {
    if (humanNetScore(table) <= 0) return true;
    const upgrades = findSssRobotUpgrades(table, random);
    if (!upgrades.length) return false;
    let score = Number.POSITIVE_INFINITY;
    withUpgrades(table, upgrades, () => {
      score = humanNetScore(table);
    });
    return score <= 0;
  });
}

function redrawSssHumanHole(table: SssTable, human: SssPlayer): void {
  const others = players(table).filter((p) => p.uid !== human.uid);
  const used = new Map<number, number>();
  for (const p of others) {
    for (const card of p.hole || []) used.set(card, (used.get(card) || 0) + 1);
  }
  const pool: number[] = [];
  for (const card of handLogic.deckFor(table.playMode)) {
    const n = used.get(card) || 0;
    if (n > 0) used.set(card, n - 1);
    else pool.push(card);
  }
  if (pool.length < 13) return;
  shuffleInPlace(pool);
  human.hole = pool.slice(0, 13);
  human.options = handLogic.arrange(human.hole, 3);
  human.result = null;
  human.front = undefined;
  human.middle = undefined;
  human.back = undefined;
  syncSssDeck(table);
}

/**
 * After deal/arrange options, before beginHandStats: redraw extreme human holes
 * until bot upgrade can make human net ≤0. Failure → warn only.
 */
export function ensureSssDealControllable(
  io: SssIO,
  table: SssTable,
  attempts = DEAL_REDRAW_ATTEMPTS,
  random: () => number = Math.random,
): void {
  if (!table.hand || !hasLiveHuman(table)) return;
  if (!controllableRobots(table).length) return;
  for (const human of players(table).filter(isHuman)) {
    if (isSssDealControllable(table, random)) continue;
    let ok = false;
    for (let n = 0; n < attempts; n += 1) {
      redrawSssHumanHole(table, human);
      if (isSssDealControllable(table, random)) {
        ok = true;
        break;
      }
    }
    if (!ok) {
      io.log?.warn?.(
        "Sss deal not controllable after redraws; later PrePay fail may only log",
        table.roomId,
        human.uid,
      );
    }
  }
}

function forceSssHumanLose(io: SssIO, table: SssTable): void {
  const lose = buildSssCandidates(table).find((c) => c.id === "lose");
  if (lose) {
    applySssDecision(table, decisionFromLoseCandidate(lose));
    if (humanNetScore(table) <= 0) return;
  }
  // SSS holes are fully visible after deal — never rewrite human cards or clamp scores.
  io.log?.error?.(
    "Sss PrePay failed; no unshown robot upgrade, keeping natural (no net cap)",
    table.roomId,
  );
}

/**
 * Sequence (product): PrePay natural first → on failure upgrade unshown bots
 * → then settle commits fair once. SSS hands are fully visible to the owner
 * after deal, so do not rewrite human cards or clamp net scores.
 */
export async function ensureSssReservedOrForceLose(
  io: SssIO,
  table: SssTable,
): Promise<void> {
  const hand = table.hand;
  if (!hand || !hasLiveHuman(table)) return;
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return;
  if (!wallet.awaitReserveLottery && !wallet.reserveLottery) return;

  const scores = computeSssPayouts(table);
  if (humanNetScore(table, scores) <= 0) return;

  const items = buildSssPrepayItems(table, io, scores);
  if (!items.length) return;

  const outcome = buildSeatPrepayOutcome(table.roomId, table.currentInning, items);
  // Hand is the SEAT_NET finance round (same object beginSeatFinance binds).
  const round = hand as unknown as AuthorityRound;
  await ensureReservedOrForceLose({
    tryReserve: async () => {
      if (wallet.awaitReserveLottery) {
        await wallet.awaitReserveLottery(table as never, round, items, outcome);
      } else {
        await Promise.resolve(wallet.reserveLottery!(table as never, round, items, outcome));
      }
      round.seatReserveOutcome = outcome;
    },
    forceLose: () => forceSssHumanLose(io, table),
    log: io.log,
    context: "Sss PrePay failed once; forcing PLAYER_LOSE without retry",
  });
}
