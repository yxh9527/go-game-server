import { randomUUID } from "node:crypto";
import { scoreToMoney } from "../../../wallet/money-format";
import { walletOf } from "../../../wallet/index";
import { financeRound, usesLottery } from "../../hundred/finance";
import { commitShoeHand } from "../../hundred/card-shoe/fair-proof";
import type { HundredBet } from "../../hundred/types";
import type {
  BairenAdapter,
  BairenEngineHand,
  BairenEngineIO,
  BairenEngineTable,
} from "../../hundred/bairen/types";
import { selectControlCandidate } from "../orchestrator";
import type {
  ControlCandidate,
  ControlDecision,
  ControlMode,
  PoolControlFinance,
} from "../types";
import type { HumanLiability } from "./baccarat-candidates";
import {
  classifyByPayout,
  getFanBoDanAdapter,
  isArcadeTurntableTable,
  pickLoseCandidate,
  pickWinCandidate,
  splitAreaLiability,
  type ElectronicPayoutSample,
  type ElectronicSpecialKind,
} from "../electronic";

export interface BairenControlPayload {
  hand: BairenEngineHand;
  electronicMeta?: {
    kind: ElectronicSpecialKind;
    reversePayoutScore?: number;
    normalPayoutScore?: number;
    payoutScore?: number;
    winningAreaCount?: number;
  };
}

export interface BairenCandidateOptions {
  sampleCount?: number;
  rng?: () => number;
  /** Force electronic special-point filtering on/off; default auto-detect arcade. */
  electronic?: boolean;
}

const DEFAULT_SAMPLE_COUNT = 64;
const ARCADE_ROOM_TYPES = new Set([53, 54, 55, 56, 57]);

function isElectronicTable(table: BairenEngineTable): boolean {
  const id = table.config?.id;
  if (typeof id === "string" && id.startsWith("arcade-")) return true;
  return ARCADE_ROOM_TYPES.has(Number(table.roomType));
}

interface SampledHand extends ElectronicPayoutSample {
  hand: BairenEngineHand;
  liability: HumanLiability;
  reversePayoutScore?: number;
  reverseBetScore?: number;
}

/** Inclusive percentile: floor((n-1)*p) on ascending samples. */
function percentileAt(sortedAsc: readonly number[], percentile: number): number {
  if (!sortedAsc.length) return 0;
  const p = Math.min(1, Math.max(0, percentile));
  const idx = Math.floor((sortedAsc.length - 1) * p);
  return sortedAsc[idx]!;
}

function classifyFanBoDan(
  naturalReverse: number,
  candidateReverse: number,
  reversePayouts: readonly number[],
): boolean {
  if (naturalReverse > 0 && candidateReverse >= naturalReverse * 1.5) return true;
  if (!reversePayouts.length) return false;
  const sorted = [...reversePayouts].sort((a, b) => a - b);
  return candidateReverse >= percentileAt(sorted, 0.9);
}

function sessionFor(table: BairenEngineTable, uid: number, io?: BairenEngineIO) {
  return table.playerSessions?.get(uid) || io?.sessionFor?.(uid);
}

export function hasHumanBets(table: BairenEngineTable, io?: BairenEngineIO): boolean {
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (session && !session.bot) return true;
  }
  return false;
}

function oddsOf(table: BairenEngineTable, hand: BairenEngineHand): Readonly<Record<number, number>> {
  return hand.areaOdds || table.rules.betAreaOdds;
}

/** Aligns with reserveBeforeReveal: reserved stake + betNet, humans only. */
export function humanLiability(
  table: BairenEngineTable,
  hand: BairenEngineHand,
  adapter: BairenAdapter,
  io?: BairenEngineIO,
): HumanLiability {
  const odds = oddsOf(table, hand);
  const factor = hand.betReserveFactor || 1;
  let betScore = 0,
    payoutScore = 0;
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (!session || session.bot) continue;
    let net = 0;
    for (const bet of bets as readonly HundredBet[]) {
      betScore += bet.total;
      net += adapter.betNet(hand, bet, odds);
      payoutScore += bet.total * factor;
    }
    payoutScore += net;
  }
  return { betScore, payoutScore };
}

function candidateOf(
  id: string,
  mode: ControlMode,
  liability: HumanLiability,
  hand: BairenEngineHand,
): ControlCandidate {
  return {
    id,
    mode,
    betAmount: scoreToMoney(liability.betScore),
    payout: scoreToMoney(liability.payoutScore),
    payload: { hand } satisfies BairenControlPayload,
  };
}

export function buildBairenCandidates(
  table: BairenEngineTable,
  natural: BairenEngineHand,
  adapter: BairenAdapter,
  io?: BairenEngineIO,
  options: BairenCandidateOptions = {},
): ControlCandidate[] {
  const sampleCount = options.sampleCount ?? DEFAULT_SAMPLE_COUNT;
  const rng = options.rng ?? Math.random;
  const useElectronic = options.electronic ?? isElectronicTable(table);
  const naturalLiability = humanLiability(table, natural, adapter, io);
  const naturalCandidate = candidateOf("natural", "NATURAL", naturalLiability, natural);

  let lose = { liability: naturalLiability, hand: natural };
  let win = { liability: naturalLiability, hand: natural };

  if (adapter.resampleHand) {
    if (useElectronic) {
      const arcade = isArcadeTurntableTable(table);
      const samples: SampledHand[] = [
        {
          payoutScore: naturalLiability.payoutScore,
          hand: natural,
          liability: naturalLiability,
          winningAreaCount: natural.winningAreas?.length,
        },
      ];
      if (arcade) {
        const naturalSplit = splitAreaLiability(table, natural, adapter, io);
        samples[0]!.reversePayoutScore = naturalSplit.reverse.payoutScore;
        samples[0]!.reverseBetScore = naturalSplit.reverse.betScore;
      }
      for (let i = 0; i < sampleCount; i += 1) {
        const hand = adapter.resampleHand(table, natural, rng);
        const liability = humanLiability(table, hand, adapter, io);
        const sample: SampledHand = {
          payoutScore: liability.payoutScore,
          hand,
          liability,
          winningAreaCount: hand.winningAreas?.length,
        };
        if (arcade) {
          const split = splitAreaLiability(table, hand, adapter, io);
          sample.reversePayoutScore = split.reverse.payoutScore;
          sample.reverseBetScore = split.reverse.betScore;
        }
        samples.push(sample);
      }
      const payouts = samples.map((s) => s.payoutScore);
      const reverseBetTotal = samples[0]!.reverseBetScore ?? 0;
      const reversePayouts =
        arcade && reverseBetTotal > 0
          ? samples.map((s) => s.reversePayoutScore ?? 0)
          : [];
      const naturalReverse = samples[0]!.reversePayoutScore ?? 0;
      for (const sample of samples) {
        sample.kind = classifyByPayout(naturalLiability.payoutScore, sample.payoutScore, {
          samplePayouts: payouts,
        });
        // Tag extreme reverse exposure for audit only (keep HIGH_PAYOUT if already set).
        if (
          arcade &&
          reverseBetTotal > 0 &&
          sample.kind !== "HIGH_PAYOUT" &&
          classifyFanBoDan(naturalReverse, sample.reversePayoutScore ?? 0, reversePayouts)
        ) {
          sample.kind = "FAN_BO_DAN";
        }
      }
      if (arcade) {
        // Arcade lose/win MUST minimize/maximize TOTAL human payout, which already
        // includes reverse areas 16..30 via humanLiability. Do not let FAN_BO_DAN /
        // HIGH_PAYOUT special filtering pick a higher total payout.
        for (const sample of samples) {
          if (sample.liability.payoutScore < lose.liability.payoutScore) {
            lose = { liability: sample.liability, hand: sample.hand };
          }
          if (sample.liability.payoutScore > win.liability.payoutScore) {
            win = { liability: sample.liability, hand: sample.hand };
          }
        }
      } else {
        const losePick = pickLoseCandidate(samples);
        const winPick = pickWinCandidate(samples);
        if (losePick) lose = { liability: losePick.sample.liability, hand: losePick.sample.hand };
        if (winPick) win = { liability: winPick.liability, hand: winPick.hand };
      }
    } else {
      for (let i = 0; i < sampleCount; i += 1) {
        const hand = adapter.resampleHand(table, natural, rng);
        const liability = humanLiability(table, hand, adapter, io);
        if (liability.payoutScore < lose.liability.payoutScore) lose = { liability, hand };
        if (liability.payoutScore > win.liability.payoutScore) win = { liability, hand };
      }
    }
  }

  let candidates = [
    naturalCandidate,
    candidateOf("lose", "PLAYER_LOSE", lose.liability, lose.hand),
    candidateOf("win", "PLAYER_WIN", win.liability, win.hand),
  ];

  if (useElectronic) {
    const fanBoDan = getFanBoDanAdapter();
    if (fanBoDan.enabled(table)) {
      candidates = fanBoDan.transformCandidates(candidates, {
        table,
        naturalPayoutScore: naturalLiability.payoutScore,
        adapter,
        io,
      }) as ControlCandidate[];
    }
  }

  return candidates;
}

export function applyBairenDecision(
  io: BairenEngineIO,
  table: BairenEngineTable,
  adapter: BairenAdapter,
  natural: BairenEngineHand,
  decision: ControlDecision,
): BairenEngineHand {
  const payload = decision.candidate.payload as BairenControlPayload | undefined;
  if (!payload?.hand || decision.selectedCandidateId === "natural" || payload.hand === natural) {
    return natural;
  }
  const hand = payload.hand;
  hand.controlTask = natural.controlTask;
  hand.betReserveFactor = hand.betReserveFactor ?? natural.betReserveFactor;
  table.hand = hand;
  const deal = hand.fairDeal;
  if (deal) {
    commitShoeHand(io, table, deal.cards, deal.start, deal.actions, deal.cutPos);
    syncLiveShoe(table, hand);
  } else {
    adapter.commitFairHand?.(io, table, hand);
  }
  return hand;
}

/** Blackjack (and similar) keep a live shoe cursor across hands. */
function syncLiveShoe(table: BairenEngineTable, hand: BairenEngineHand) {
  const shoe = (table as { blackjackShoe?: { cards: number[]; cursor: number } }).blackjackShoe;
  const end = (hand as { shoeEnd?: number }).shoeEnd;
  if (!shoe || !hand.fairDeal || end == null) return;
  const cards = hand.fairDeal.cards;
  if (shoe.cards.length === cards.length) {
    for (let i = 0; i < cards.length; i += 1) shoe.cards[i] = cards[i];
  } else {
    shoe.cards.splice(0, shoe.cards.length, ...cards);
  }
  shoe.cursor = end;
}

function firstHuman(table: BairenEngineTable, io?: BairenEngineIO) {
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    const session = sessionFor(table, uid, io);
    if (session && !session.bot) return session;
  }
  return undefined;
}

function controlRoute(table: BairenEngineTable): {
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

export async function selectBairenControl(
  io: BairenEngineIO,
  table: BairenEngineTable,
  adapter: BairenAdapter,
  natural: BairenEngineHand,
  options: BairenCandidateOptions = {},
): Promise<ControlDecision | null> {
  if (!adapter.resampleHand) return null;
  if (!hasHumanBets(table, io)) return null;
  const route = controlRoute(table);
  if (!route) {
    const log = (io as { log?: { warn?(...args: unknown[]): void } }).log;
    log?.warn?.(
      "Bairen pool control skipped: missing finance_level or game_number",
      table.roomId,
    );
    return null;
  }
  const wallet = walletOf(io);
  if (!usesLottery(wallet, table)) return null;
  const controller = wallet.lotteryFor?.(table);
  if (!controller?.getPoolControlDecision) return null;

  const human = firstHuman(table, io);
  const round = financeRound(table);
  const identity = controller.identity(table, round);
  const candidates = buildBairenCandidates(table, natural, adapter, io, options);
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
