import { roomFee } from "../../seat/room-fee";
import { randomUUID } from "node:crypto";
import { makeDeck, shuffle } from "../../cards/deck";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import type { AuthorityRound, FinanceSettlementInput } from "../../../wallet/types";
import { usesLottery } from "../../hundred/finance";
import { awardPots } from "../../../games/holdem/pots";
import { compareWithSuit, evaluate3 } from "../../../games/zjh/hand";
import { ZJH_OP as OP } from "../../../games/zjh/messages";
import { roomRules } from "../../../games/zjh/config";
import type { ZjhIO, ZjhPlayer, ZjhTable } from "../../../games/zjh/types";
import { ensureReservedOrForceLose, decisionFromLoseCandidate } from "../hundred/prepay-force-lose";
import { selectControlCandidate } from "../orchestrator";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";
import { buildSeatPrepayOutcome } from "./prepay-outcome";

export interface HumanLiability {
  betScore: number;
  payoutScore: number;
}

export interface ZjhShowdownEval {
  ranked: { member: ZjhPlayer; eval: ReturnType<typeof evaluate3> }[];
  payouts: Map<number, number>;
  liability: HumanLiability;
}

export interface ZjhRobotUpgrade {
  robotUid: number;
  hole: number[];
  revive: boolean;
}

export interface ZjhControlPayload {
  upgrade: ZjhRobotUpgrade | null;
}

function participants(table: ZjhTable): ZjhPlayer[] {
  return table.hand?.participants || table.hand?.statsPlayers || [];
}

function livePlayers(table: ZjhTable): ZjhPlayer[] {
  return participants(table).filter((p) => !p.folded);
}

function isHuman(player: Pick<ZjhPlayer, "bot">): boolean {
  return !player.bot;
}

function isBot(player: Pick<ZjhPlayer, "bot">): boolean {
  return Boolean(player.bot);
}

function voluntarilyFolded(player: ZjhPlayer): boolean {
  return player.folded && player.lastOperation === OP.FOLD;
}

/** Controllable robots: not publicly revealed; skip voluntary folds. */
function controllableRobots(table: ZjhTable): ZjhPlayer[] {
  return participants(table).filter(
    (p) =>
      isBot(p) &&
      Array.isArray(p.hole) &&
      p.hole.length === 3 &&
      !p.publicCards &&
      !voluntarilyFolded(p),
  );
}

export function hasLiveHuman(table: ZjhTable): boolean {
  return livePlayers(table).some(isHuman);
}

export function computeZjhPayouts(table: ZjhTable): Map<number, number> {
  const hand = table.hand;
  const players = participants(table);
  const payouts = new Map<number, number>(players.map((p) => [p.uid, 0]));
  if (!hand) return payouts;
  const ranked = livePlayers(table)
    .map((p) => ({ member: p, eval: evaluate3(p.hole) }))
    .sort((a, b) => compareWithSuit(b.eval, a.eval));
  if (!ranked.length) return payouts;
  if (players.some((p) => !p.folded && p.point === 0) && ranked.length > 1) {
    const result = awardPots(players, ranked, hand.bankerId, compareWithSuit);
    for (const [uid, amount] of result.payout) payouts.set(uid, amount);
    return payouts;
  }
  const winners = ranked.filter((r) => compareWithSuit(r.eval, ranked[0].eval) === 0);
  const capacity = roomRules(table.cfg, table).maxPeople;
  const order = winners.sort(
    (a, b) =>
      ((a.member.pos - table.dealerPos + capacity - 1) % capacity) -
      ((b.member.pos - table.dealerPos + capacity - 1) % capacity),
  );
  order.forEach((r, i) =>
    payouts.set(
      r.member.uid,
      Math.floor(hand.pot / order.length) + (i < hand.pot % order.length ? 1 : 0),
    ),
  );
  return payouts;
}

export function evaluateZjhShowdown(table: ZjhTable): ZjhShowdownEval {
  const ranked = livePlayers(table)
    .map((p) => ({ member: p, eval: evaluate3(p.hole) }))
    .sort((a, b) => compareWithSuit(b.eval, a.eval));
  const payouts = computeZjhPayouts(table);
  let betScore = 0,
    payoutScore = 0;
  for (const p of participants(table)) {
    if (!isHuman(p)) continue;
    betScore += p.totalBet;
    const won = payouts.get(p.uid) || 0;
    payoutScore += won - roomFee(won - p.totalBet);
  }
  return { ranked, payouts, liability: { betScore, payoutScore } };
}

function remainingDeckCards(dealt: readonly number[]): number[] {
  const used = new Set(dealt);
  return makeDeck().filter((card) => !used.has(card));
}

function findStrongerHandFromRemaining(
  remaining: readonly number[],
  humanEval: ReturnType<typeof evaluate3>,
): number[] | null {
  const n = remaining.length;
  if (n < 3) return null;
  for (let i = 0; i < n - 2; i += 1) {
    for (let j = i + 1; j < n - 1; j += 1) {
      for (let k = j + 1; k < n; k += 1) {
        const hole = [remaining[i]!, remaining[j]!, remaining[k]!];
        if (compareWithSuit(evaluate3(hole), humanEval) > 0) return hole;
      }
    }
  }
  return null;
}

/**
 * Pick the weakest controllable robot and give it three remaining cards that
 * beat the strongest live human. Never mutates looked/public human holes.
 */
export function findStrongerRobotUpgrade(
  table: ZjhTable,
  human?: ZjhPlayer,
): ZjhRobotUpgrade | null {
  const humans = livePlayers(table).filter(isHuman);
  const focus = human && humans.includes(human) ? human : humans[0];
  if (!focus || !Array.isArray(focus.hole) || focus.hole.length !== 3) return null;
  let strongestHuman = focus;
  for (const other of humans) {
    if (compareWithSuit(evaluate3(other.hole), evaluate3(strongestHuman.hole)) > 0) {
      strongestHuman = other;
    }
  }
  const robots = controllableRobots(table);
  if (!robots.length) return null;
  let target = robots[0]!;
  for (const robot of robots.slice(1)) {
    if (compareWithSuit(evaluate3(robot.hole), evaluate3(target.hole)) < 0) target = robot;
  }
  const dealt = participants(table).flatMap((p) => (Array.isArray(p.hole) ? p.hole : []));
  const stronger = findStrongerHandFromRemaining(
    remainingDeckCards(dealt),
    evaluate3(strongestHuman.hole),
  );
  if (!stronger) return null;
  return { robotUid: target.uid, hole: stronger.slice(), revive: target.folded };
}

function primaryHuman(table: ZjhTable): ZjhPlayer | undefined {
  return livePlayers(table).find(isHuman) || participants(table).find(isHuman);
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  upgrade: ZjhRobotUpgrade | null,
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload: { upgrade } satisfies ZjhControlPayload,
  };
}

function liabilityAfterUpgrade(table: ZjhTable, upgrade: ZjhRobotUpgrade): HumanLiability {
  const robot = participants(table).find((p) => p.uid === upgrade.robotUid);
  if (!robot) return evaluateZjhShowdown(table).liability;
  const previousHole = robot.hole.slice();
  const previousFolded = robot.folded;
  robot.hole = upgrade.hole.slice();
  if (upgrade.revive) robot.folded = false;
  const liability = evaluateZjhShowdown(table).liability;
  robot.hole = previousHole;
  robot.folded = previousFolded;
  return liability;
}

export function buildZjhCandidates(table: ZjhTable): ControlCandidate[] {
  const natural = evaluateZjhShowdown(table);
  const naturalCandidate = candidateOf("natural", "NATURAL", natural.liability, null);
  const human = primaryHuman(table);
  if (!human) return [naturalCandidate];
  const upgrade = findStrongerRobotUpgrade(table, human);
  if (!upgrade) return [naturalCandidate];
  const loseLiability = liabilityAfterUpgrade(table, upgrade);
  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", loseLiability, upgrade),
  ];
}

export function applyZjhDecision(table: ZjhTable, decision: ControlDecision): boolean {
  if (decision.selectedCandidateId === "natural") return false;
  const payload = decision.candidate.payload as ZjhControlPayload | undefined;
  const upgrade = payload?.upgrade;
  if (!upgrade) return false;
  const robot = participants(table).find((p) => p.uid === upgrade.robotUid);
  if (!robot || robot.publicCards) return false;
  robot.hole = upgrade.hole.slice();
  if (upgrade.revive || robot.folded) {
    robot.folded = false;
  }
  return true;
}

function controlRoute(table: ZjhTable): {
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

function seatFinanceRound(table: ZjhTable): { inning: number } {
  const inning = Number(table.currentInning);
  const holder = table as ZjhTable & { lotteryRound?: { inning: number } };
  if (!holder.lotteryRound || holder.lotteryRound.inning !== inning) {
    holder.lotteryRound = { inning };
  }
  return holder.lotteryRound;
}

function humanSession(table: ZjhTable, io?: ZjhIO) {
  const human = primaryHuman(table);
  if (!human) return undefined;
  return io?.sessionFor?.(human.uid) || {
    userId: human.uid,
    currency: "CNY",
    bot: false,
  };
}

export async function selectZjhControl(
  io: ZjhIO,
  table: ZjhTable,
): Promise<ControlDecision | null> {
  if (!hasLiveHuman(table)) return null;
  const route = controlRoute(table);
  if (!route) {
    io.log?.warn?.(
      "ZJH pool control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return null;
  const controller = wallet.lotteryFor?.(table as never);
  if (!controller?.getPoolControlDecision) return null;

  const candidates = buildZjhCandidates(table);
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

/** Live-human pot return minus stake: system owes when positive. */
/** Camp human net (payout − bet across all humans). Controllability uses this total. */
export function humanNetWin(table: ZjhTable): number {
  const { liability } = evaluateZjhShowdown(table);
  return liability.payoutScore - liability.betScore;
}

export function buildZjhPrepayItems(table: ZjhTable, io?: ZjhIO): FinanceSettlementInput[] {
  const payouts = computeZjhPayouts(table);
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
    const won = payouts.get(player.uid) || 0;
    const pump = roomFee(won - player.totalBet);
    items.push({
      session,
      pump,
      payout: won - pump,
    });
  }
  return items;
}

const DEAL_RESHUFFLE_ATTEMPTS = 40;

/** Deal 3 hole cards to every seated participant from `deck` (same order as beginHand). */
export function dealZjhInitialHoles(table: ZjhTable, deck: number[]): void {
  const hand = table.hand;
  if (!hand) return;
  hand.deck = deck.slice();
  hand.deckPos = 0;
  for (const p of participants(table)) {
    p.hole = hand.deck.slice(hand.deckPos, hand.deckPos + 3);
    hand.deckPos += 3;
  }
}

/** Deal-time: some controllable bot already beats strongest human, or remaining shoe can upgrade. */
export function isZjhDealControllable(table: ZjhTable): boolean {
  const humans = livePlayers(table).filter(
    (p) => isHuman(p) && Array.isArray(p.hole) && p.hole.length === 3,
  );
  const bots = controllableRobots(table);
  if (!humans.length || !bots.length) return true;
  let strongest = humans[0]!;
  for (const other of humans.slice(1)) {
    if (compareWithSuit(evaluate3(other.hole), evaluate3(strongest.hole)) > 0) strongest = other;
  }
  if (bots.some((bot) => compareWithSuit(evaluate3(bot.hole), evaluate3(strongest.hole)) > 0)) {
    return true;
  }
  return findStrongerRobotUpgrade(table, strongest) != null;
}

/**
 * After initial deal: each retry rebuilds + shuffles a full deck and redeals every seat.
 * Exhaust → warn only; keep last deal (no score clamp).
 */
/** Skip when no live human — all-bot tables deal the natural shoe immediately. */
export function ensureZjhDealControllable(
  io: ZjhIO,
  table: ZjhTable,
  attempts = DEAL_RESHUFFLE_ATTEMPTS,
  rng: () => number = Math.random,
): void {
  if (!table.hand || !hasLiveHuman(table)) return;
  if (!controllableRobots(table).length) return;
  if (isZjhDealControllable(table)) return;
  for (let n = 0; n < attempts; n += 1) {
    const deck = shuffle(makeDeck(), rng, table.hand.cutCardIndex);
    dealZjhInitialHoles(table, deck);
    if (isZjhDealControllable(table)) return;
  }
  io.log?.warn?.(
    "ZJH deal not controllable after reshuffles; later PrePay fail may only log",
    table.roomId,
  );
}

function forceZjhHumanLose(io: ZjhIO, table: ZjhTable): void {
  const lose = buildZjhCandidates(table).find((c) => c.id === "lose");
  if (lose) {
    applyZjhDecision(table, decisionFromLoseCandidate(lose));
    if (humanNetWin(table) <= 0) return;
  }
  io.log?.error?.(
    "ZJH PrePay failed; no unrevealed robot upgrade, keeping natural (no net cap)",
    table.roomId,
  );
}

/**
 * Sequence (product): PrePay natural first → on failure upgrade unrevealed bots
 * → settle commits fair once. Do not control/break before PrePay.
 */
export async function ensureZjhReservedOrForceLose(
  io: ZjhIO,
  table: ZjhTable,
): Promise<void> {
  const hand = table.hand;
  if (!hand || !hasLiveHuman(table)) return;
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table as never)) return;
  if (!wallet.awaitReserveLottery && !wallet.reserveLottery) return;
  if (humanNetWin(table) <= 0) return;

  const items = buildZjhPrepayItems(table, io);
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
      forceZjhHumanLose(io, table);
    },
    log: io.log,
    context: "ZJH PrePay failed once; forcing PLAYER_LOSE without retry",
  });
}
