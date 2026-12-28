import { randomUUID } from "node:crypto";
import { shuffle } from "../../cards/deck";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import { financeRound } from "../../hundred/finance";
import { winningAreas, netScore } from "../../../games/dragon-tiger/rules";
import type {
  DragonTigerNaturalSnapshot,
  DragonTigerPrepared,
  DragonTigerPayment,
  DragonTigerResult,
  DragonTigerTable,
  DragonTigerPrices,
} from "../../../games/dragon-tiger/types";
import type { HundredBet } from "../../hundred/types";
import type { TableIO } from "../../game-types";
import { selectControlCandidate } from "../orchestrator";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";
import type { HumanLiability } from "./baccarat-candidates";
import {
  bankerTableLiability,
  hasHumanBanker,
  humanBankerNet,
} from "./banker-liability";

export interface DragonTigerControlPayload {
  dragon: number;
  tiger: number;
  start: number;
  workTail: number[];
  areaOdds: DragonTigerPrices;
}

export interface DragonTigerCandidateOptions {
  sampleCount?: number;
  rng?: () => number;
}

const DEFAULT_SAMPLE_COUNT = 64;

function sessionFor(
  table: DragonTigerTable,
  uid: number,
  io?: Pick<TableIO, "sessionFor">,
) {
  return table.playerSessions?.get(uid) || io?.sessionFor?.(uid);
}

/** Same payout math as dragon-tiger engine payoutAdapter.calculate. */
export function calculateDragonTigerPayment(
  _table: DragonTigerTable,
  result: Pick<DragonTigerResult, "areas" | "areaOdds">,
  mine: readonly HundredBet[],
): DragonTigerPayment {
  const areaWinningScores: Record<number, number> = {},
    betOdds: Record<number, number> = {};
  let realScore = 0,
    stake = 0;
  for (const bet of mine) {
    const price = result.areaOdds[bet.areaId]?.oddsList[0];
    const net = netScore(bet, result, price);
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
  table: DragonTigerTable,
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
  table: DragonTigerTable,
  dragon: number,
  tiger: number,
  areaOdds: DragonTigerPrices | undefined,
  io?: Pick<TableIO, "sessionFor">,
  playMode: unknown = table.playMode,
): HumanLiability {
  const { areas, d, t, result: outcome } = winningAreas(dragon, tiger, playMode);
  const result = {
    areas,
    d,
    t,
    result: outcome,
    areaOdds: areaOdds || ({} as DragonTigerPrices),
  };
  let betScore = 0,
    payoutScore = 0;
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (!session || session.bot) continue;
    const payment = calculateDragonTigerPayment(table, result, bets);
    betScore += bets.reduce((sum, bet) => sum + bet.total, 0);
    payoutScore += payment.payout;
  }
  return { betScore, payoutScore };
}

/** Player-side liability (no human-banker fold; banker desks use bankerOnlyLiability). */
export function systemLiability(
  table: DragonTigerTable,
  dragon: number,
  tiger: number,
  areaOdds: DragonTigerPrices | undefined,
  io?: Pick<TableIO, "sessionFor">,
  playMode: unknown = table.playMode,
): HumanLiability {
  return humanLiability(table, dragon, tiger, areaOdds, io, playMode);
}

function settlementsFor(
  table: DragonTigerTable,
  dragon: number,
  tiger: number,
  areaOdds: DragonTigerPrices | undefined,
  playMode: unknown = table.playMode,
) {
  const { areas, d, t, result: outcome } = winningAreas(dragon, tiger, playMode);
  const result = {
    areas,
    d,
    t,
    result: outcome,
    areaOdds: areaOdds || ({} as DragonTigerPrices),
  };
  const settlements = new Map<number, ReturnType<typeof calculateDragonTigerPayment>>();
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    settlements.set(uid, calculateDragonTigerPayment(table, result, bets));
  }
  return settlements;
}

/** Total stake on the table (bot + human); used as banker-control betScore hint. */
export function tableStakeHint(table: DragonTigerTable): number {
  let total = 0;
  for (const bets of table.playerBets.values()) {
    for (const bet of bets) total += bet.total;
  }
  return total;
}

/** Human-banker desk liability from bankerNet only (no human bettor payout). */
export function bankerOnlyLiability(
  table: DragonTigerTable,
  dragon: number,
  tiger: number,
  areaOdds: DragonTigerPrices | undefined,
  playMode: unknown = table.playMode,
): HumanLiability {
  const settlements = settlementsFor(table, dragon, tiger, areaOdds, playMode);
  const bankerNet = humanBankerNet(table, settlements, table.config.bankerAreas);
  return bankerTableLiability(bankerNet, tableStakeHint(table));
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  payload: DragonTigerControlPayload,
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
  natural: DragonTigerPrepared,
  dragon: number,
  tiger: number,
  work: readonly number[],
  start: number,
): DragonTigerControlPayload {
  return {
    dragon,
    tiger,
    start,
    workTail: work.slice(),
    areaOdds: natural.areaOdds,
  };
}

/** Mingpai keeps the shown dragon card fixed at index 0 without duplicating it. */
function sampleDragonTigerWork(
  remaining: readonly number[],
  fixDragon: boolean,
  naturalDragon: number,
  rng: () => number,
  cutCardIndex?: number,
): number[] {
  if (!fixDragon) return shuffle(remaining, rng, cutCardIndex);
  const pool = remaining.slice();
  const index = pool.indexOf(naturalDragon);
  if (index >= 0) pool.splice(index, 1);
  return [naturalDragon, ...shuffle(pool, rng)];
}

export function buildDragonTigerCandidates(
  table: DragonTigerTable,
  natural: DragonTigerPrepared,
  io?: Pick<TableIO, "sessionFor">,
  options: DragonTigerCandidateOptions = {},
): ControlCandidate[] {
  const sampleCount = options.sampleCount ?? DEFAULT_SAMPLE_COUNT;
  const rng = options.rng ?? Math.random;
  const start = natural.next - 2;
  const remaining = table.deck.slice(start);
  const naturalLiability = systemLiability(
    table,
    natural.dragon,
    natural.tiger,
    natural.areaOdds,
    io,
  );
  const naturalPayload = payloadFrom(
    natural,
    natural.dragon,
    natural.tiger,
    remaining,
    start,
  );
  const naturalCandidate = candidateOf("natural", "NATURAL", naturalLiability, naturalPayload);

  let lose: { liability: HumanLiability; payload: DragonTigerControlPayload } = {
    liability: naturalLiability,
    payload: naturalPayload,
  };
  let win: { liability: HumanLiability; payload: DragonTigerControlPayload } = {
    liability: naturalLiability,
    payload: naturalPayload,
  };
  const fixDragon = table.playMode === 3;
  const naturalDragon = natural.dragon;

  for (let i = 0; i < sampleCount; i += 1) {
    const work = sampleDragonTigerWork(
      remaining, fixDragon, naturalDragon, rng, start === 0 ? table.cutCardIndex : 0,
    );
    if (work.length < 2) continue;
    const dragon = work[0],
      tiger = work[1];
    const liability = systemLiability(table, dragon, tiger, natural.areaOdds, io);
    const payload = payloadFrom(natural, dragon, tiger, work, start);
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
 * Mingpai (playMode 3) keeps the already-shown dragon card fixed.
 */
export function buildDragonTigerBankerCandidates(
  table: DragonTigerTable,
  natural: DragonTigerPrepared,
  options: DragonTigerCandidateOptions = {},
): ControlCandidate[] {
  const sampleCount = options.sampleCount ?? DEFAULT_SAMPLE_COUNT;
  const rng = options.rng ?? Math.random;
  const start = natural.next - 2;
  const remaining = table.deck.slice(start);
  const naturalSettlements = settlementsFor(
    table,
    natural.dragon,
    natural.tiger,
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
    natural.dragon,
    natural.tiger,
    remaining,
    start,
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
  const fixDragon = table.playMode === 3;
  const naturalDragon = natural.dragon;
  const stakeHint = tableStakeHint(table);

  for (let i = 0; i < sampleCount; i += 1) {
    const work = sampleDragonTigerWork(
      remaining, fixDragon, naturalDragon, rng, start === 0 ? table.cutCardIndex : 0,
    );
    if (work.length < 2) continue;
    const dragon = work[0],
      tiger = work[1];
    const settlements = settlementsFor(table, dragon, tiger, natural.areaOdds);
    const bankerNet = humanBankerNet(table, settlements, table.config.bankerAreas);
    const liability = bankerTableLiability(bankerNet, stakeHint);
    const payload = payloadFrom(natural, dragon, tiger, work, start);
    if (bankerNet < lose.bankerNet) lose = { liability, payload, bankerNet };
    if (bankerNet > win.bankerNet) win = { liability, payload, bankerNet };
  }

  return [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", lose.liability, lose.payload),
    candidateOf("win", "PLAYER_WIN", win.liability, win.payload),
  ];
}

function sameHand(
  left: { dragon: number; tiger: number },
  right: { dragon: number; tiger: number },
) {
  return left.dragon === right.dragon && left.tiger === right.tiger;
}

function captureNaturalShoe(table: DragonTigerTable, natural: DragonTigerPrepared) {
  if (table.controlNaturalSnapshot) return;
  const start = natural.next - 2;
  const snap: DragonTigerNaturalSnapshot = {
    workTail: table.deck.slice(start),
    prepared: {
      dragon: natural.dragon,
      tiger: natural.tiger,
      next: natural.next,
      areaOdds: natural.areaOdds,
      bankers: natural.bankers,
      bankerExposure: natural.bankerExposure?.slice(),
    },
  };
  table.controlNaturalSnapshot = snap;
}

function restoreNaturalShoe(
  table: DragonTigerTable,
  natural: DragonTigerPrepared,
): DragonTigerPrepared {
  const snap = table.controlNaturalSnapshot;
  if (!snap) {
    table.preparedHand = natural;
    return natural;
  }
  const start = snap.prepared.next - 2;
  table.deck = table.deck.slice(0, start).concat(snap.workTail);
  const prepared: DragonTigerPrepared = {
    dragon: snap.prepared.dragon,
    tiger: snap.prepared.tiger,
    next: snap.prepared.next,
    areaOdds: snap.prepared.areaOdds,
    bankers: natural.bankers,
    bankerExposure: natural.bankerExposure?.slice(),
  };
  table.preparedHand = prepared;
  return prepared;
}

/** Local shoe/hand only; fair proof is committed once after cycle4 finalizes. */
export function applyDragonTigerDecision(
  _io: TableIO,
  table: DragonTigerTable,
  natural: DragonTigerPrepared,
  decision: ControlDecision,
): DragonTigerPrepared {
  const payload = decision.candidate.payload as DragonTigerControlPayload | undefined;
  if (!payload || decision.selectedCandidateId === "natural" || sameHand(payload, natural)) {
    return restoreNaturalShoe(table, natural);
  }
  captureNaturalShoe(table, natural);
  const { dragon, tiger, start, workTail, areaOdds } = payload;
  table.deck = table.deck.slice(0, start).concat(workTail);
  const prepared: DragonTigerPrepared = {
    dragon,
    tiger,
    next: start + 2,
    areaOdds,
    bankers: natural.bankers,
    bankerExposure: natural.bankerExposure?.slice(),
  };
  table.preparedHand = prepared;
  return prepared;
}

function firstHuman(
  table: DragonTigerTable,
  io?: Pick<TableIO, "sessionFor">,
) {
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (session && !session.bot) return session;
  }
  return undefined;
}

function firstHumanBankerSession(table: DragonTigerTable) {
  for (const b of table.preparedHand?.bankers || []) {
    if (b.entry.session && !b.entry.session.bot) return b.entry.session;
  }
  return undefined;
}

function controlRoute(table: DragonTigerTable): {
  gameId: number;
  level: number;
  agent: number;
} | null {
  const cfg = table.cfg as DragonTigerTable["cfg"] & {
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

async function runDragonTigerPoolControl(
  io: TableIO,
  table: DragonTigerTable,
  candidates: ControlCandidate[],
  identityUser: { userId?: number | string; currency?: string } | undefined,
): Promise<ControlDecision | null> {
  const route = controlRoute(table);
  if (!route) {
    const log = (io as { log?: { warn?(...args: unknown[]): void } }).log;
    log?.warn?.(
      "Dragon-tiger pool control skipped: missing finance_level or game_number",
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

export async function selectDragonTigerControl(
  io: TableIO,
  table: DragonTigerTable,
  natural: DragonTigerPrepared,
  options: DragonTigerCandidateOptions = {},
): Promise<ControlDecision | null> {
  if (hasHumanBanker(table)) return null;
  return runDragonTigerPoolControl(
    io,
    table,
    buildDragonTigerCandidates(table, natural, io, options),
    firstHuman(table, io),
  );
}

/** Rule 2: human banker + no human bets — pool-check bankerNet cover. */
export async function selectDragonTigerBankerControl(
  io: TableIO,
  table: DragonTigerTable,
  natural: DragonTigerPrepared,
  options: DragonTigerCandidateOptions = {},
): Promise<ControlDecision | null> {
  if (!hasHumanBanker(table) || hasHumanBets(table, io)) return null;
  return runDragonTigerPoolControl(
    io,
    table,
    buildDragonTigerBankerCandidates(table, natural, options),
    firstHumanBankerSession(table),
  );
}
