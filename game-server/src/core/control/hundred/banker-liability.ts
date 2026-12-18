import type { HundredBankerAllocation } from "../../hundred/card-shoe/types";
import type { HumanLiability } from "./baccarat-candidates";

export type SettlementScores = {
  areaWinningScores: Record<number, number>;
};

type BankerHandTable = {
  preparedHand?: { bankers?: readonly HundredBankerAllocation[] } | null;
};

/** True when lock() left at least one non-bot banker allocation on the hand. */
export function hasHumanBanker(table: BankerHandTable): boolean {
  const bankers = table.preparedHand?.bankers;
  if (!bankers?.length) return false;
  return bankers.some((b) => b.entry.session && !b.entry.session.bot);
}

/**
 * Sum of non-bot banker scores for a candidate outcome.
 * Matches core/hundred/banker.ts plannedPayments allocation math.
 */
export function humanBankerNet(
  table: BankerHandTable,
  settlements: ReadonlyMap<number, SettlementScores>,
  bankerAreas: readonly (readonly number[])[],
): number {
  const bankers = table.preparedHand?.bankers;
  if (!bankers?.length) return 0;

  const nets = bankerAreas.map(
    (ids) =>
      -[...settlements.values()].reduce(
        (sum, payment) =>
          sum + ids.reduce((n, id) => n + (payment.areaWinningScores[id] || 0), 0),
        0,
      ),
  );

  let total = 0;
  for (const b of bankers) {
    if (!b.entry.session || b.entry.session.bot) continue;
    const net = nets[b.bankerType - 1];
    if (
      !Number.isSafeInteger(net) ||
      !Number.isSafeInteger(b.cap) ||
      !Number.isSafeInteger(b.denominator)
    ) {
      throw new Error("Invalid hundred banker exposure");
    }
    const score = b.denominator
      ? Number((BigInt(net) * BigInt(b.cap)) / BigInt(b.denominator))
      : 0;
    total += score;
  }
  return total;
}

/**
 * Banker-table liability for pool control when a human is banker and only bots (or nobody) bet.
 * RPC net = max(0, bankerNet): only banker wins need pool cover.
 */
export function bankerTableLiability(bankerNet: number, stakeHint: number): HumanLiability {
  const betScore = Math.max(1, Math.abs(stakeHint));
  return { betScore, payoutScore: betScore + Math.max(0, bankerNet) };
}

/**
 * Legacy map of merged system-net into bet/payout scores.
 * Prefer bankerTableLiability for human-banker control; kept for tests/helpers.
 */
export function toSystemLiability(
  bettor: HumanLiability,
  bankerNet: number,
): HumanLiability {
  const systemNet = bettor.payoutScore - bettor.betScore + bankerNet;
  const betScore = Math.max(1, bettor.betScore);
  return { betScore, payoutScore: betScore + Math.max(0, systemNet) };
}

/** Fold banker net into bettor liability when a human banker is present. */
export function applyBankerLiability(
  table: BankerHandTable,
  bettor: HumanLiability,
  settlements: ReadonlyMap<number, SettlementScores>,
  bankerAreas: readonly (readonly number[])[],
): HumanLiability {
  if (!hasHumanBanker(table)) return bettor;
  return toSystemLiability(bettor, humanBankerNet(table, settlements, bankerAreas));
}
