import { randomUUID } from "node:crypto";
import { shuffle } from "../../cards/deck";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import { financeRound } from "../../hundred/finance";
import { drawBaccarat, winningAreas, winningOdds } from "../../../games/baccarat/rules";
import type {
  BaccaratNaturalSnapshot,
  BaccaratPrepared,
  BaccaratPayment,
  BaccaratResult,
  BaccaratTable,
} from "../../../games/baccarat/types";
import type { HundredBet } from "../../hundred/types";
import type { TableIO } from "../../game-types";
import type { CardShoePrices } from "../../hundred/card-shoe/types";
import { selectControlCandidate } from "../orchestrator";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";
import {
  bankerTableLiability,
  hasHumanBanker,
  humanBankerNet,
} from "./banker-liability";

export interface BaccaratControlPayload {
  player: number[];
  banker: number[];
  start: number;
  consumed: number;
  workTail: number[];
  areaOdds: CardShoePrices;
}

export interface BaccaratCandidateOptions {
  sampleCount?: number;
  rng?: () => number;
}

export interface HumanLiability {
  betScore: number;
  payoutScore: number;
}

const DEFAULT_SAMPLE_COUNT = 64;

function sessionFor(
  table: BaccaratTable,
  uid: number,
  io?: Pick<TableIO, "sessionFor">,
) {
  return table.playerSessions?.get(uid) || io?.sessionFor?.(uid);
}

/** Same payout math as baccarat engine payoutAdapter.calculate. */
export function calculateBaccaratPayment(
  table: BaccaratTable,
  result: Pick<BaccaratResult, "player" | "banker" | "areas" | "areaOdds">,
  mine: readonly HundredBet[],
): BaccaratPayment {
  const areaWinningScores: Record<number, number> = {},
    betOdds: Record<number, number> = {};
  let realScore = 0,
    stake = 0;
  for (const bet of mine) {
    const tier =
      bet.areaId === 6
        ? result.banker.length - 2
        : bet.areaId === 7
          ? result.player.length - 2
          : bet.areaId === 8
            ? result.player.length + result.banker.length - 4
            : 0;
    const price =
      result.areaOdds?.[bet.areaId]?.oddsList[tier] ??
      Math.round(winningOdds(bet.areaId, result, table.config) * 100);
    if (!Number.isSafeInteger(price) || price < 0)
      throw new Error("Invalid baccarat payout price");
    const net =
      result.areas.includes(3) && [1, 2].includes(bet.areaId)
        ? 0
        : result.areas.includes(bet.areaId)
          ? Number((BigInt(bet.total) * BigInt(price)) / 100n)
          : -bet.total;
    realScore += net;
    stake += bet.total;
    areaWinningScores[bet.areaId] = net;
    betOdds[bet.areaId] = price / 100;
  }
  return {
    realScore,
    areaWinningScores,
    betOdds,
    payout: stake + realScore,
    credited: false,
    notified: false,
  };
}

export function hasHumanBets(
  table: BaccaratTable,
  io?: Pick<TableIO, "sessionFor">,
): boolean {
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (session && !session.bot) return true;
  }
  return false;
}

export function humanLiability(
  table: BaccaratTable,
  player: readonly number[],
  banker: readonly number[],
  areaOdds: CardShoePrices | undefined,
  io?: Pick<TableIO, "sessionFor">,
): HumanLiability {
  const { areas, p, b } = winningAreas(player, banker);
  const result = { player: player.slice(), banker: banker.slice(), areas, p, b, areaOdds };
  let betScore = 0,
    payoutScore = 0;
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (!session || session.bot) continue;
    const payment = calculateBaccaratPayment(table, result, bets);
    betScore += bets.reduce((sum, bet) => sum + bet.total, 0);
    payoutScore += payment.payout;
  }
  return { betScore, payoutScore };
}

/** Player-side liability (no human-banker fold; banker desks use bankerOnlyLiability). */
export function systemLiability(
  table: BaccaratTable,
  player: readonly number[],
  banker: readonly number[],
  areaOdds: CardShoePrices | undefined,
  io?: Pick<TableIO, "sessionFor">,
): HumanLiability {
  return humanLiability(table, player, banker, areaOdds, io);
}

function settlementsFor(
  table: BaccaratTable,
  player: readonly number[],
  banker: readonly number[],
  areaOdds: CardShoePrices | undefined,
) {
  const { areas, p, b } = winningAreas(player, banker);
  const result = { player: player.slice(), banker: banker.slice(), areas, p, b, areaOdds };
  const settlements = new Map<number, ReturnType<typeof calculateBaccaratPayment>>();
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    settlements.set(uid, calculateBaccaratPayment(table, result, bets));
  }
  return settlements;
}

/** Total stake on the table (bot + human); used as banker-control betScore hint. */
export function tableStakeHint(table: BaccaratTable): number {
  let total = 0;
  for (const bets of table.playerBets.values()) {
    for (const bet of bets) total += bet.total;
  }
  return total;
}

/** Human-banker desk liability from bankerNet only (no human bettor payout). */
export function bankerOnlyLiability(
  table: BaccaratTable,
  player: readonly number[],
  banker: readonly number[],
  areaOdds: CardShoePrices | undefined,
): HumanLiability {
  const settlements = settlementsFor(table, player, banker, areaOdds);
  const bankerNet = humanBankerNet(table, settlements, table.config.bankerAreas);
  return bankerTableLiability(bankerNet, tableStakeHint(table));
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  payload: BaccaratControlPayload,
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload,
  };
}

function payloadFrom(
  natural: BaccaratPrepared,
  player: readonly number[],
  banker: readonly number[],
  work: readonly number[],
  consumed: number,
): BaccaratControlPayload {
  return {
    player: player.slice(),
    banker: banker.slice(),
    start: natural.start,
    consumed,
    workTail: work.slice(),
    areaOdds: natural.areaOdds,
  };
}

/** Mingpai keeps player0/banker0 fixed at draw indices 0/2 without duplicating them. */
function sampleBaccaratWork(
  remaining: readonly number[],
  fixFirst: boolean,
  player0: number,
  banker0: number,
  rng: () => number,
  cutCardIndex?: number,
): number[] {
  if (!fixFirst) return shuffle(remaining, rng, cutCardIndex);
  const pool = remaining.slice();
  const removeOne = (card: number) => {
    const index = pool.indexOf(card);
    if (index >= 0) pool.splice(index, 1);
  };
  removeOne(player0);
  removeOne(banker0);
  const shuffled = shuffle(pool, rng);
  const work = shuffled.slice();
  work.splice(0, 0, player0);
  work.splice(2, 0, banker0);
  return work;
}

export function buildBaccaratCandidates(
  table: BaccaratTable,
  natural: BaccaratPrepared,
  io?: Pick<TableIO, "sessionFor">,
  options: BaccaratCandidateOptions = {},
): ControlCandidate[] {
  const sampleCount = options.sampleCount ?? DEFAULT_SAMPLE_COUNT;
  const rng = options.rng ?? Math.random;
  const start = natural.start;
  const remaining = table.deck.slice(start);
  const naturalConsumed = natural.next - start;
  const naturalLiability = systemLiability(
    table,
    natural.player,
    natural.banker,
    natural.areaOdds,
    io,
  );
  const naturalPayload = payloadFrom(
    natural,
    natural.player,
    natural.banker,
    remaining,
    naturalConsumed,
  );
  const naturalCandidate = candidateOf("natural", "NATURAL", naturalLiability, naturalPayload);

  let lose: { liability: HumanLiability; payload: BaccaratControlPayload } = {
    liability: naturalLiability,
    payload: naturalPayload,
  };
  let win: { liability: HumanLiability; payload: BaccaratControlPayload } = {
    liability: naturalLiability,
    payload: naturalPayload,
  };
  const player0 = natural.player[0];
  const banker0 = natural.banker[0];
  const fixFirst = table.playMode === 3;

  for (let i = 0; i < sampleCount; i += 1) {
    const work = sampleBaccaratWork(
      remaining, fixFirst, player0, banker0, rng, start === 0 ? table.cutCardIndex : 0,
    );
    if (work.length < 6) continue;
    const dealt = drawBaccarat(work, 0);
    const liability = systemLiability(table, dealt.player, dealt.banker, natural.areaOdds, io);
    const payload = payloadFrom(natural, dealt.player, dealt.banker, work, dealt.next);
    if (liability.payoutScore < lose.liability.payoutScore) lose = { liability, payload };
    if (liability.payoutScore > win.liability.payoutScore) win = { liability, payload };
  }

  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", lose.liability, lose.payload),
    candidateOf("win", "PLAYER_WIN", win.liability, win.payload),
  ];
}

/**
 * Human-banker candidates: PLAYER_LOSE minimizes bankerNet; NATURAL is current cards.
 * Mingpai (playMode 3) keeps already-shown first cards fixed.
 */
export function buildBaccaratBankerCandidates(
  table: BaccaratTable,
  natural: BaccaratPrepared,
  options: BaccaratCandidateOptions = {},
): ControlCandidate[] {
  const sampleCount = options.sampleCount ?? DEFAULT_SAMPLE_COUNT;
  const rng = options.rng ?? Math.random;
  const start = natural.start;
  const remaining = table.deck.slice(start);
  const naturalConsumed = natural.next - start;
  const naturalSettlements = settlementsFor(
    table,
    natural.player,
    natural.banker,
    natural.areaOdds,
  );
  const naturalBankerNet = humanBankerNet(
    table,
    naturalSettlements,
    table.config.bankerAreas,
  );
  const naturalLiability = bankerTableLiability(naturalBankerNet, tableStakeHint(table));
  const naturalPayload = payloadFrom(
    natural,
    natural.player,
    natural.banker,
    remaining,
    naturalConsumed,
  );
  const naturalCandidate = candidateOf("natural", "NATURAL", naturalLiability, naturalPayload);

  let lose = {
    liability: naturalLiability,
    payload: naturalPayload,
    bankerNet: naturalBankerNet,
  };
  let win = {
    liability: naturalLiability,
    payload: naturalPayload,
    bankerNet: naturalBankerNet,
  };
  const player0 = natural.player[0];
  const banker0 = natural.banker[0];
  const fixFirst = table.playMode === 3;
  const stakeHint = tableStakeHint(table);

  for (let i = 0; i < sampleCount; i += 1) {
    const work = sampleBaccaratWork(
      remaining, fixFirst, player0, banker0, rng, start === 0 ? table.cutCardIndex : 0,
    );
    if (work.length < 6) continue;
    const dealt = drawBaccarat(work, 0);
    const settlements = settlementsFor(table, dealt.player, dealt.banker, natural.areaOdds);
    const bankerNet = humanBankerNet(table, settlements, table.config.bankerAreas);
    const liability = bankerTableLiability(bankerNet, stakeHint);
    const payload = payloadFrom(natural, dealt.player, dealt.banker, work, dealt.next);
    if (bankerNet < lose.bankerNet) lose = { liability, payload, bankerNet };
    if (bankerNet > win.bankerNet) win = { liability, payload, bankerNet };
  }

  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", lose.liability, lose.payload),
    candidateOf("win", "PLAYER_WIN", win.liability, win.payload),
  ];
}

function sameHands(
  left: { player: readonly number[]; banker: readonly number[] },
  right: { player: readonly number[]; banker: readonly number[] },
) {
  return (
    left.player.length === right.player.length &&
    left.banker.length === right.banker.length &&
    left.player.every((card, index) => card === right.player[index]) &&
    left.banker.every((card, index) => card === right.banker[index])
  );
}

function captureNaturalShoe(table: BaccaratTable, natural: BaccaratPrepared) {
  if (table.controlNaturalSnapshot) return;
  const snap: BaccaratNaturalSnapshot = {
    workTail: table.deck.slice(natural.start),
    prepared: {
      player: natural.player.slice(),
      banker: natural.banker.slice(),
      start: natural.start,
      next: natural.next,
      areaOdds: natural.areaOdds,
      bankers: natural.bankers,
      bankerExposure: natural.bankerExposure?.slice(),
    },
  };
  table.controlNaturalSnapshot = snap;
}

function restoreNaturalShoe(table: BaccaratTable, natural: BaccaratPrepared): BaccaratPrepared {
  const snap = table.controlNaturalSnapshot;
  if (!snap) {
    table.preparedHand = natural;
    return natural;
  }
  table.deck = table.deck.slice(0, snap.prepared.start).concat(snap.workTail);
  const prepared: BaccaratPrepared = {
    player: snap.prepared.player.slice(),
    banker: snap.prepared.banker.slice(),
    start: snap.prepared.start,
    next: snap.prepared.next,
    areaOdds: snap.prepared.areaOdds,
    bankers: natural.bankers,
    bankerExposure: natural.bankerExposure?.slice(),
  };
  table.preparedHand = prepared;
  return prepared;
}

/** Local shoe/hand only; fair proof is committed once after cycle4 finalizes. */
export function applyBaccaratDecision(
  _io: TableIO,
  table: BaccaratTable,
  natural: BaccaratPrepared,
  decision: ControlDecision,
): BaccaratPrepared {
  const payload = decision.candidate.payload as BaccaratControlPayload | undefined;
  if (!payload || decision.selectedCandidateId === "natural" || sameHands(payload, natural)) {
    return restoreNaturalShoe(table, natural);
  }
  captureNaturalShoe(table, natural);
  const { player, banker, start, consumed, workTail, areaOdds } = payload;
  table.deck = table.deck.slice(0, start).concat(workTail);
  const prepared: BaccaratPrepared = {
    player: player.slice(),
    banker: banker.slice(),
    start,
    next: start + consumed,
    areaOdds,
    bankers: natural.bankers,
    bankerExposure: natural.bankerExposure?.slice(),
  };
  table.preparedHand = prepared;
  return prepared;
}

function firstHuman(
  table: BaccaratTable,
  io?: Pick<TableIO, "sessionFor">,
) {
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (session && !session.bot) return session;
  }
  return undefined;
}

function firstHumanBankerSession(table: BaccaratTable) {
  for (const b of table.preparedHand?.bankers || []) {
    if (b.entry.session && !b.entry.session.bot) return b.entry.session;
  }
  return undefined;
}

function controlRoute(table: BaccaratTable): {
  gameId: number;
  level: number;
  agent: number;
} | null {
  const cfg = table.cfg as BaccaratTable["cfg"] & {
    game_number?: unknown;
    finance_level?: unknown;
  };
  const gameId = Number(cfg?.game_number);
  const level = Number(cfg?.finance_level);
  const agent = Number(table.agentId);
  if (!Number.isSafeInteger(gameId) || gameId <= 0) return null;
  if (cfg?.finance_level == null || cfg.finance_level === "") return null;
  if (!Number.isInteger(level) || level < 0 || level > 0xffffffff) return null;
  if (!Number.isInteger(agent) || agent < 0 || agent > 0xffffffff) return null;
  return { gameId, level, agent };
}

async function runBaccaratPoolControl(
  io: TableIO,
  table: BaccaratTable,
  candidates: ControlCandidate[],
  identityUser: { userId?: number | string; currency?: string } | undefined,
): Promise<ControlDecision | null> {
  const route = controlRoute(table);
  if (!route) {
    const log = (io as { log?: { warn?(...args: unknown[]): void } }).log;
    log?.warn?.(
      "Baccarat pool control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const controller = walletOf(io).lotteryFor?.(table);
  if (!controller?.getPoolControlDecision) return null;

  const round = financeRound(table);
  const identity = controller.identity(table, round);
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
      roundId: identity.roundId || `gg-${table.roomId}-${table.inning}`,
      gameId: route.gameId,
      agent: route.agent,
      level: route.level,
      currencyType: identityUser?.currency || "CNY",
      userId: Number(identityUser?.userId) || 0,
      candidates,
      preferredMode: "NATURAL",
      roomId: table.roomId,
      roomType: table.roomType,
      tableId: table.roomId,
    },
  );
}

export async function selectBaccaratControl(
  io: TableIO,
  table: BaccaratTable,
  natural: BaccaratPrepared,
  options: BaccaratCandidateOptions = {},
): Promise<ControlDecision | null> {
  if (hasHumanBanker(table)) return null;
  return runBaccaratPoolControl(
    io,
    table,
    buildBaccaratCandidates(table, natural, io, options),
    firstHuman(table, io),
  );
}

/** Rule 2: human banker + no human bets — pool-check bankerNet cover. */
export async function selectBaccaratBankerControl(
  io: TableIO,
  table: BaccaratTable,
  natural: BaccaratPrepared,
  options: BaccaratCandidateOptions = {},
): Promise<ControlDecision | null> {
  if (!hasHumanBanker(table) || hasHumanBets(table, io)) return null;
  return runBaccaratPoolControl(
    io,
    table,
    buildBaccaratBankerCandidates(table, natural, options),
    firstHumanBankerSession(table),
  );
}
