import { roomFee } from "../../seat/room-fee";
import { randomUUID } from "node:crypto";
import { shuffle } from "../../cards/deck";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import type { AuthorityRound, FinanceSettlementInput } from "../../../wallet/types";
import { usesLottery } from "../../hundred/finance";
import { compareHands, evaluate } from "../../../games/niuniu/hand";
import type { NiuHand, NiuRules } from "../../../games/niuniu/hand";
import type { NiuniuIO, NiuniuPlayer, NiuniuTable } from "../../../games/niuniu/types";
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

export interface NiuniuRobotUpgrade {
  robotUid: number;
  hole: number[];
}

export interface NiuniuControlPayload {
  upgrade: NiuniuRobotUpgrade | null;
}

export interface NiuniuShowdownEval {
  scores: Map<number, number>;
  liability: HumanLiability;
}

function players(table: NiuniuTable): NiuniuPlayer[] {
  return table.hand?.players || [];
}

function isHuman(player: Pick<NiuniuPlayer, "bot">): boolean {
  return !player.bot;
}

function isBot(player: Pick<NiuniuPlayer, "bot">): boolean {
  return Boolean(player.bot);
}

function handRules(table: NiuniuTable): NiuRules {
  return table.hand?.rules || table.roomRules;
}

function laiZiOf(table: NiuniuTable): number {
  return table.hand?.laiZi ?? -1;
}

/** Controllable robots: hole complete and not yet publicly shown. */
export function controllableRobots(table: NiuniuTable): NiuniuPlayer[] {
  return players(table).filter(
    (p) => isBot(p) && Array.isArray(p.hole) && p.hole.length === 5 && !p.shown,
  );
}

export function hasLiveHuman(table: NiuniuTable): boolean {
  return players(table).some(isHuman);
}

function primaryHuman(table: NiuniuTable): NiuniuPlayer | undefined {
  return players(table).find(isHuman);
}

function fullDeck(playMode: number): number[] {
  return Array.from({ length: playMode === 7 ? 55 : 52 }, (_, i) => i);
}

export function remainingDeckCards(table: NiuniuTable): number[] {
  const used = new Set(players(table).flatMap((p) => (Array.isArray(p.hole) ? p.hole : [])));
  return fullDeck(table.playMode).filter((card) => !used.has(card));
}

/** Effective stake for liability: xian = ante×bankerMultiple×bet; banker = sum of xian stakes. */
export function humanStake(table: NiuniuTable, human: NiuniuPlayer): number {
  const hand = table.hand;
  if (!hand) return 1;
  const factor = table.ante * hand.bankerMultiple;
  if (human.uid === hand.bankerUid) {
    let sum = 0;
    for (const p of hand.players) {
      if (p.uid === human.uid) continue;
      sum += factor * (p.bet || 0);
    }
    return Math.max(1, sum);
  }
  return Math.max(1, factor * (human.bet || 0));
}

export function humanLiability(table: NiuniuTable, human: NiuniuPlayer, score: number): HumanLiability {
  const betScore = humanStake(table, human);
  // SEAT_NET PrePay reserves system net payout = human net win, not stake+win.
  return {
    betScore,
    payoutScore: Math.max(0, score - roomFee(score)),
  };
}

/** Same net-score rules as `games/niuniu/engine.payouts` (kept local to avoid import cycles). */
export function computeNiuniuPayouts(table: NiuniuTable): Map<number, number> {
  const hand = table.hand!;
  const banker = players(table).find((p) => p.uid === hand.bankerUid)!;
  const scores = new Map(hand.players.map((p) => [p.uid, 0]));
  let bank = banker.openingPoint;
  const winners: { p: NiuniuPlayer; amount: number }[] = [];
  for (const p of hand.players) {
    if (p === banker) continue;
    const won = compareHands(p.result, banker.result) > 0;
    const multiple = p.bet === null ? 0 : p.bet;
    const factor = table.ante * hand.bankerMultiple * multiple;
    const amount = Math.min(
      p.openingPoint,
      Math.floor(factor * (won ? p.result.belv : banker.result.belv)),
    );
    if (won) winners.push({ p, amount });
    else {
      scores.set(p.uid, -amount);
      bank += amount;
    }
  }
  winners.sort((a, b) => compareHands(b.p.result, a.p.result) || a.p.pos - b.p.pos);
  for (const { p, amount } of winners) {
    const win = Math.min(amount, bank);
    scores.set(p.uid, win);
    bank -= win;
  }
  scores.set(banker.uid, bank - banker.openingPoint);
  const excess = Math.max(0, scores.get(banker.uid)! - banker.openingPoint);
  if (excess > 0) {
    const losers = hand.players.filter((p) => scores.get(p.uid)! < 0);
    const loss = losers.reduce((sum, p) => sum - scores.get(p.uid)!, 0);
    let left = excess;
    losers.forEach((p, i) => {
      const refund =
        i === losers.length - 1
          ? left
          : Number((BigInt(excess) * BigInt(-scores.get(p.uid)!)) / BigInt(loss));
      scores.set(p.uid, scores.get(p.uid)! + refund);
      left -= refund;
    });
    scores.set(banker.uid, banker.openingPoint);
  }
  return scores;
}

export function evaluateNiuniuShowdown(table: NiuniuTable): NiuniuShowdownEval {
  const scores = computeNiuniuPayouts(table);
  const human = primaryHuman(table);
  if (!human) {
    return { scores, liability: { betScore: 0, payoutScore: 0 } };
  }
  return {
    scores,
    liability: humanLiability(table, human, scores.get(human.uid) || 0),
  };
}

function* combinations(items: readonly number[], k: number): Generator<number[]> {
  const n = items.length;
  if (k > n || k <= 0) return;
  const idx = Array.from({ length: k }, (_, i) => i);
  for (;;) {
    yield idx.map((i) => items[i]!);
    let i = k - 1;
    while (i >= 0 && idx[i] === n - k + i) i -= 1;
    if (i < 0) return;
    idx[i]! += 1;
    for (let j = i + 1; j < k; j += 1) idx[j] = idx[j - 1]! + 1;
  }
}

function tryEvaluate(
  hole: readonly number[],
  rules: NiuRules,
  laiZi: number,
): NiuHand | null {
  try {
    return evaluate(hole, rules, laiZi);
  } catch {
    return null;
  }
}

function beats(
  hole: readonly number[],
  target: Pick<NiuHand, "strength" | "tie">,
  rules: NiuRules,
  laiZi: number,
): number[] | null {
  const result = tryEvaluate(hole, rules, laiZi);
  if (!result || compareHands(result, target) <= 0) return null;
  return hole.slice();
}

/** Prefer special constructions, then expanding high-card windows. */
export function findStrongerHole(
  remaining: readonly number[],
  target: Pick<NiuHand, "strength" | "tie">,
  rules: NiuRules,
  laiZi: number,
): number[] | null {
  if (remaining.length < 5) return null;

  const byRank = new Map<number, number[]>();
  for (const card of remaining) {
    if (card >= 52) continue;
    const r = (card % 13) + 1;
    const list = byRank.get(r);
    if (list) list.push(card);
    else byRank.set(r, [card]);
  }

  const pickKicker = (used: readonly number[]): number | undefined =>
    remaining.find((c) => !used.includes(c));

  // Four of a kind
  for (const cards of byRank.values()) {
    if (cards.length < 4) continue;
    const four = cards.slice(0, 4);
    const kicker = pickKicker(four);
    if (kicker == null) continue;
    const hit = beats([...four, kicker], target, rules, laiZi);
    if (hit) return hit;
  }

  // Full house: three + pair
  const ranks = [...byRank.entries()];
  for (const [r1, c1] of ranks) {
    if (c1.length < 3) continue;
    for (const [r2, c2] of ranks) {
      if (r1 === r2 || c2.length < 2) continue;
      const hole = [...c1.slice(0, 3), ...c2.slice(0, 2)];
      const hit = beats(hole, target, rules, laiZi);
      if (hit) return hit;
    }
  }

  // Flush / straight flush by suit
  for (let suit = 0; suit < 4; suit += 1) {
    const suited = remaining.filter((c) => c < 52 && Math.floor(c / 13) === suit);
    if (suited.length < 5) continue;
    for (const hole of combinations(suited, 5)) {
      const hit = beats(hole, target, rules, laiZi);
      if (hit) return hit;
    }
  }

  // Five small (ordinary / wild special)
  const smallPool = remaining.filter((c) => c < 52 && (c % 13) + 1 < 5);
  if (smallPool.length >= 5) {
    for (const hole of combinations(smallPool, 5)) {
      const hit = beats(hole, target, rules, laiZi);
      if (hit) return hit;
    }
  }

  // Wild jokers: try strong mixes when available
  const jokers = remaining.filter((c) => c >= 52);
  if (jokers.length && rules.playMode === 7) {
    const normals = remaining.filter((c) => c < 52);
    for (let j = 1; j <= Math.min(3, jokers.length); j += 1) {
      const need = 5 - j;
      if (need < 0 || normals.length < need) continue;
      for (const jSet of combinations(jokers, j)) {
        for (const nSet of combinations(normals.slice(0, Math.min(normals.length, 16)), need)) {
          const hit = beats([...jSet, ...nSet], target, rules, laiZi);
          if (hit) return hit;
        }
      }
    }
  }

  // Expanding windows over high-facing cards (fast path before full scan)
  const sorted = [...remaining].sort((a, b) => {
    const ra = a >= 52 ? 100 + a : ((a % 13) + 1 === 1 ? 14 : (a % 13) + 1);
    const rb = b >= 52 ? 100 + b : ((b % 13) + 1 === 1 ? 14 : (b % 13) + 1);
    return rb - ra || b - a;
  });
  for (const window of [10, 16, 24, sorted.length]) {
    const pool = sorted.slice(0, Math.min(window, sorted.length));
    if (pool.length < 5) continue;
    for (const hole of combinations(pool, 5)) {
      const hit = beats(hole, target, rules, laiZi);
      if (hit) return hit;
    }
    if (window >= sorted.length) break;
  }
  return null;
}

function withUpgrade(
  table: NiuniuTable,
  upgrade: NiuniuRobotUpgrade,
  run: () => void,
): void {
  const robot = players(table).find((p) => p.uid === upgrade.robotUid);
  if (!robot) return;
  const previousHole = robot.hole.slice();
  const previousResult = robot.result;
  robot.hole = upgrade.hole.slice();
  robot.result = evaluate(robot.hole, handRules(table), laiZiOf(table));
  try {
    run();
  } finally {
    robot.hole = previousHole;
    robot.result = previousResult;
  }
}

/**
 * When the live human would receive a positive net score, find one unshown
 * robot upgrade that flips the comparison without touching human cards.
 */
export function findNiuniuRobotUpgrade(table: NiuniuTable): NiuniuRobotUpgrade | null {
  const human = primaryHuman(table);
  const hand = table.hand;
  if (!human || !hand) return null;
  const naturalScore = computeNiuniuPayouts(table).get(human.uid) || 0;
  if (naturalScore <= 0) return null;

  const rules = handRules(table);
  const laiZi = laiZiOf(table);
  const remaining = remainingDeckCards(table);

  if (human.uid !== hand.bankerUid) {
    const banker = players(table).find((p) => p.uid === hand.bankerUid);
    if (!banker || !isBot(banker) || banker.shown) return null;
    const stronger = findStrongerHole(remaining, human.result, rules, laiZi);
    if (!stronger) return null;
    return { robotUid: banker.uid, hole: stronger };
  }

  // Human is banker: upgrade one currently-losing unshown xian bot.
  let best: { upgrade: NiuniuRobotUpgrade; score: number } | null = null;
  for (const bot of controllableRobots(table)) {
    if (bot.uid === hand.bankerUid) continue;
    if (compareHands(bot.result, human.result) > 0) continue;
    const dealt = players(table).flatMap((p) => (p.uid === bot.uid ? [] : p.hole));
    const used = new Set(dealt);
    const pool = fullDeck(table.playMode).filter((c) => !used.has(c));
    // Exclude the bot's current hole from the pool so replacements stay unique.
    const stronger = findStrongerHole(
      pool.filter((c) => !bot.hole.includes(c)),
      human.result,
      rules,
      laiZi,
    );
    if (!stronger) continue;
    const upgrade = { robotUid: bot.uid, hole: stronger };
    let score = naturalScore;
    withUpgrade(table, upgrade, () => {
      score = computeNiuniuPayouts(table).get(human.uid) || 0;
    });
    if (!best || score < best.score) best = { upgrade, score };
    if (score <= 0) break;
  }
  return best?.upgrade || null;
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  upgrade: NiuniuRobotUpgrade | null,
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload: { upgrade } satisfies NiuniuControlPayload,
  };
}

function liabilityAfterUpgrade(table: NiuniuTable, upgrade: NiuniuRobotUpgrade): HumanLiability {
  const human = primaryHuman(table);
  if (!human) return evaluateNiuniuShowdown(table).liability;
  let liability = evaluateNiuniuShowdown(table).liability;
  withUpgrade(table, upgrade, () => {
    liability = humanLiability(table, human, computeNiuniuPayouts(table).get(human.uid) || 0);
  });
  return liability;
}

export function buildNiuniuCandidates(table: NiuniuTable): ControlCandidate[] {
  const natural = evaluateNiuniuShowdown(table);
  const naturalCandidate = candidateOf("natural", "NATURAL", natural.liability, null);
  const human = primaryHuman(table);
  if (!human) return [naturalCandidate];
  const humanScore = natural.scores.get(human.uid) || 0;
  if (humanScore <= 0) return [naturalCandidate];
  const upgrade = findNiuniuRobotUpgrade(table);
  if (!upgrade) return [naturalCandidate];
  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", liabilityAfterUpgrade(table, upgrade), upgrade),
  ];
}

export function applyNiuniuDecision(table: NiuniuTable, decision: ControlDecision): boolean {
  if (decision.selectedCandidateId === "natural") return false;
  const payload = decision.candidate.payload as NiuniuControlPayload | undefined;
  const upgrade = payload?.upgrade;
  if (!upgrade) return false;
  const robot = players(table).find((p) => p.uid === upgrade.robotUid);
  if (!robot || robot.shown || !isBot(robot)) return false;
  robot.hole = upgrade.hole.slice();
  robot.result = evaluate(robot.hole, handRules(table), laiZiOf(table));
  return true;
}

function controlRoute(table: NiuniuTable): {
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

function seatFinanceRound(table: NiuniuTable): { inning: number } {
  const inning = Number(table.currentInning);
  const holder = table as NiuniuTable & { lotteryRound?: { inning: number } };
  if (!holder.lotteryRound || holder.lotteryRound.inning !== inning) {
    holder.lotteryRound = { inning };
  }
  return holder.lotteryRound;
}

function humanSession(table: NiuniuTable, io?: NiuniuIO) {
  const human = primaryHuman(table);
  if (!human) return undefined;
  return io?.sessionFor?.(human.uid) || {
    userId: human.uid,
    currency: "CNY",
    bot: false,
  };
}

export async function selectNiuniuControl(
  io: NiuniuIO,
  table: NiuniuTable,
): Promise<ControlDecision | null> {
  if (!hasLiveHuman(table)) return null;
  const route = controlRoute(table);
  if (!route) {
    io.log?.warn?.(
      "Niuniu pool control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return null;
  const controller = wallet.lotteryFor?.(table as never);
  if (!controller?.getPoolControlDecision) return null;

  const candidates = buildNiuniuCandidates(table);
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

/**
 * Camp human net (all non-bot seats). System owes when this is positive.
 * Controllability is camp-total, not per-human must-lose.
 */
export function humanNetScore(table: NiuniuTable, scores?: Map<number, number>): number {
  const resolved = scores || computeNiuniuPayouts(table);
  let total = 0;
  for (const player of players(table)) {
    if (!isHuman(player)) continue;
    total += resolved.get(player.uid) || 0;
  }
  return total;
}

/** PrePay items: every registered human, payout aligned with humanLiability. */
export function buildNiuniuPrepayItems(
  table: NiuniuTable,
  io?: NiuniuIO,
  scores?: Map<number, number>,
): FinanceSettlementInput[] {
  const resolved = scores || computeNiuniuPayouts(table);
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
      payout: humanLiability(table, player, score).payoutScore,
    });
  }
  return items;
}

/** Match `visibleCards`: all 5 when stage==="show" or shown; else seeCardNo prefix. */
export function humanVisibleCardCount(table: NiuniuTable, human: NiuniuPlayer): number {
  if (human.shown || table.hand?.stage === "show") return human.hole.length;
  const rules = (table.hand?.rules || table.roomRules) as { seeCardNo?: number };
  const see = Number(rules.seeCardNo);
  return Math.max(0, Math.min(human.hole.length, Number.isFinite(see) ? see : 0));
}

/**
 * Before open (`shown`): keep the prefix the human already saw, rewrite the rest
 * so human net score <= 0. Fair commit must still happen after this (settle).
 */
export function weakenHumanUnseenHole(table: NiuniuTable, human: NiuniuPlayer, attempts = 80): boolean {
  if (human.shown) return false;
  const visible = humanVisibleCardCount(table, human);
  if (visible >= human.hole.length) return false;
  const prefix = human.hole.slice(0, visible);
  const need = human.hole.length - visible;
  const others = players(table).filter((p) => p.uid !== human.uid);
  const usedByOthers = new Set(others.flatMap((p) => (Array.isArray(p.hole) ? p.hole : [])));
  const pool = fullDeck(table.playMode).filter(
    (card) => !usedByOthers.has(card) && !prefix.includes(card),
  );
  if (pool.length < need) return false;
  const rules = handRules(table);
  const laiZi = laiZiOf(table);
  const original = human.hole.slice();
  const originalResult = human.result;
  for (let n = 0; n < attempts; n += 1) {
    // Fisher–Yates sample `need` cards from pool
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = pool[i]!;
      pool[i] = pool[j]!;
      pool[j] = tmp;
    }
    const suffix = pool.slice(0, need);
    const hole = prefix.concat(suffix);
    const result = tryEvaluate(hole, rules, laiZi);
    if (!result) continue;
    human.hole = hole;
    human.result = result;
    if (humanNetScore(table) <= 0) return true;
  }
  human.hole = original;
  human.result = originalResult;
  return false;
}

const DEAL_RESHUFFLE_ATTEMPTS = 40;

type HoleSnapshot = {
  uid: number;
  hole: number[];
  result: NiuHand;
  shown: boolean;
  bet: number | null;
};

function snapshotHoles(table: NiuniuTable): HoleSnapshot[] {
  return players(table).map((p) => ({
    uid: p.uid,
    hole: p.hole.slice(),
    result: p.result,
    shown: p.shown,
    bet: p.bet,
  }));
}

function restoreHoles(table: NiuniuTable, snapshot: readonly HoleSnapshot[]): void {
  for (const row of snapshot) {
    const p = players(table).find((player) => player.uid === row.uid);
    if (!p) continue;
    p.hole = row.hole.slice();
    p.result = row.result;
    p.shown = row.shown;
    p.bet = row.bet;
  }
}

/**
 * Dry-run the same paths as forceNiuniuHumanLose (upgrade unshown bot / weaken
 * unseen human suffix). Restores holes before returning.
 */
export function canForceNiuniuHumanLose(table: NiuniuTable): boolean {
  if (!hasLiveHuman(table) || !players(table).some(isBot)) return true;
  const hand = table.hand;
  if (!hand) return true;
  if (humanNetScore(table) <= 0) return true;

  const snapshot = snapshotHoles(table);
  try {
    const lose = buildNiuniuCandidates(table).find((c) => c.id === "lose");
    if (lose) {
      applyNiuniuDecision(table, decisionFromLoseCandidate(lose));
      if (humanNetScore(table) <= 0) return true;
      restoreHoles(table, snapshot);
    }
    for (const human of players(table).filter(isHuman)) {
      if (weakenHumanUnseenHole(table, human) && humanNetScore(table) <= 0) return true;
      restoreHoles(table, snapshot);
    }
    return false;
  } finally {
    restoreHoles(table, snapshot);
  }
}

/**
 * Deal-time (banker may be unset): prove PrePay-fail forceLose can land.
 * When banker is already set, dry-run forceLose on the live seating.
 * Before banker: try each bot as provisional banker with unit bets.
 */
export function isNiuniuHumanDealControllable(table: NiuniuTable, human: NiuniuPlayer): boolean {
  if (!Array.isArray(human.hole) || human.hole.length !== 5 || !human.result) return true;
  const bots = players(table).filter(
    (p) => isBot(p) && Array.isArray(p.hole) && p.hole.length === 5 && p.result,
  );
  if (!bots.length) return true;

  const hand = table.hand;
  if (!hand) return true;
  if (hand.bankerUid && players(table).some((p) => p.uid === hand.bankerUid)) {
    return canForceNiuniuHumanLose(table);
  }

  const snapshot = snapshotHoles(table);
  const savedBanker = hand.bankerUid;
  const savedMultiple = hand.bankerMultiple;
  try {
    for (const bot of bots) {
      hand.bankerUid = bot.uid;
      hand.bankerMultiple = Math.max(1, hand.bankerMultiple || 1);
      for (const p of players(table)) {
        if (p.uid === bot.uid) p.bet = null;
        else if (p.bet == null) p.bet = 1;
      }
      if (canForceNiuniuHumanLose(table)) return true;
      restoreHoles(table, snapshot);
    }
    return false;
  } finally {
    hand.bankerUid = savedBanker;
    hand.bankerMultiple = savedMultiple;
    restoreHoles(table, snapshot);
  }
}

function isNiuniuDealControllable(table: NiuniuTable): boolean {
  return players(table)
    .filter(isHuman)
    .every((human) => isNiuniuHumanDealControllable(table, human));
}

/** Deal 5 hole cards to every seated player from `deck` (same order as beginHand). */
export function dealNiuniuInitialHoles(table: NiuniuTable, deck: number[]): void {
  const hand = table.hand;
  if (!hand) return;
  hand.deck = deck.slice();
  const list = players(table);
  const rules = handRules(table);
  const laiZi = laiZiOf(table);
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i]!;
    p.hole = deck.slice(i * 5, i * 5 + 5);
    p.result = evaluate(p.hole, rules, laiZi);
  }
}

/**
 * After deal/evaluate, before beginHandStats: each retry rebuilds + shuffles a full
 * deck and redeals every seat. Exhaust → warn only; keep last deal.
 */
/** Skip when no live human — all-bot tables deal the natural shoe immediately. */
export function ensureNiuniuDealControllable(
  io: NiuniuIO,
  table: NiuniuTable,
  attempts = DEAL_RESHUFFLE_ATTEMPTS,
  rng: () => number = Math.random,
): void {
  if (!table.hand || !hasLiveHuman(table)) return;
  if (!players(table).some(isBot)) return;
  if (isNiuniuDealControllable(table)) return;
  for (let n = 0; n < attempts; n += 1) {
    const deck = shuffle(fullDeck(table.playMode), rng, table.hand.cutCardIndex);
    dealNiuniuInitialHoles(table, deck);
    if (isNiuniuDealControllable(table)) return;
  }
  io.log?.warn?.(
    "Niuniu deal not controllable after reshuffles; later PrePay fail may only log",
    table.roomId,
  );
}

/**
 * PrePay failed → make human lose before fair commit:
 * 1) upgrade unshown bots, 2) weaken human unseen cards.
 * If still not losing: log only — never clamp settlement scores.
 */
export function forceNiuniuHumanLose(io: NiuniuIO, table: NiuniuTable): void {
  const lose = buildNiuniuCandidates(table).find((c) => c.id === "lose");
  if (lose) {
    applyNiuniuDecision(table, decisionFromLoseCandidate(lose));
    if (humanNetScore(table) <= 0) return;
  }
  for (const human of players(table).filter(isHuman)) {
    if (weakenHumanUnseenHole(table, human) && humanNetScore(table) <= 0) {
      io.log?.error?.(
        "Niuniu PrePay failed; broke unseen human cards",
        table.roomId,
      );
      return;
    }
  }
  io.log?.error?.(
    "Niuniu PrePay failed; no upgrade/weaken path, keeping natural (no net cap)",
    table.roomId,
  );
}

/**
 * Sequence (product): PrePay natural first → on failure break cards → then settle
 * commits fair once. Do not control/break before PrePay.
 */
export async function ensureNiuniuReservedOrForceLose(
  io: NiuniuIO,
  table: NiuniuTable,
): Promise<void> {
  const hand = table.hand;
  if (!hand || !hasLiveHuman(table)) return;
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return;
  if (!wallet.awaitReserveLottery && !wallet.reserveLottery) return;

  const scores = computeNiuniuPayouts(table);
  if (humanNetScore(table, scores) <= 0) return;

  const items = buildNiuniuPrepayItems(table, io, scores);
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
      delete round.seatRejectedPrepayOutcome;
    },
    forceLose: () => {
      // Natural win was refused: never PrePay that same outcome again at settle.
      round.seatRejectedPrepayOutcome = outcome;
      forceNiuniuHumanLose(io, table);
    },
    log: io.log,
    context: "Niuniu PrePay failed once; forcing PLAYER_LOSE without retry",
  });
}
