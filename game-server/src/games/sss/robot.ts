import type { SssPlan } from "./types.ts";
import type { HandResult } from "./hand.ts";
import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { evaluate, validArrangement } = await rel<typeof import("./hand.ts")>(
  import.meta.url,
  "./hand.ts",
  v,
);
const { pair } = await rel<typeof import("./scoring.ts")>(import.meta.url, "./scoring.ts", v);
export interface SssDecisionPlayer {
  uid: number;
  openingPoint: number;
  bot?: boolean;
  hole: number[];
  options: SssPlan[];
  result?: HandResult | null;
  front?: number[];
  middle?: number[];
  back?: number[];
}
export interface SssDecisionContext {
  point: number;
  ante: number;
  opponents: { point: number; plans: SssPlan[] }[];
}
const ratings = new WeakMap<SssPlan, HandResult>();
const rate = (option: SssPlan): HandResult => {
  if (!ratings.has(option)) ratings.set(option, evaluate(option.front, option.middle, option.back));
  return ratings.get(option)!;
};
function legalPlan(
  hole: readonly number[],
  plan: { front?: unknown; middle?: unknown; back?: unknown },
): plan is SssPlan {
  return validArrangement(hole, plan.front, plan.middle, plan.back);
}
export function decisionContext(
  table: {
    ante: number;
    hand?: { players: (SssDecisionPlayer | { uid: number; bot: true })[] } | null;
  },
  actor: { uid: number; openingPoint: number },
): SssDecisionContext {
  return {
    point: actor.openingPoint,
    ante: table.ante,
    opponents: table
      .hand!.players.filter((p): p is SssDecisionPlayer => p.uid !== actor.uid && !p.bot)
      .map((p) => ({
        point: p.openingPoint,
        plans: (p.result
          ? [{ front: p.front, middle: p.middle, back: p.back }]
          : p.options.slice(0, 3)
        )
          .filter((plan): plan is SssPlan => legalPlan(p.hole, plan))
          .map((plan) => ({
            front: plan.front.slice(),
            middle: plan.middle.slice(),
            back: plan.back.slice(),
          })),
      })),
  };
}
export function choose<T extends SssPlan>(
  options: readonly T[],
  random = Math.random,
  context?: SssDecisionContext | null,
): T | null {
  if (!options.length) return null;
  if (context?.opponents.some((p) => p.plans.length)) {
    const candidates = options
      .filter((option) => !rate(option).isWater)
      .map((option) => {
        const result = rate(option);
        let total = 0;
        for (const opponent of context.opponents) {
          if (!opponent.plans.length) continue;
          const values = opponent.plans.map((plan) => {
            const compared = pair({ result }, { result: rate(plan) });
            const water =
              (compared.water.reduce((n, w) => n + w, 0) + compared.specialWater) *
              (compared.horse ? 2 : 1) *
              (compared.oneScoop || compared.twoScoop ? 2 : 1);
            return (
              Math.sign(water) *
              Math.min(Math.abs(water * context.ante), context.point, opponent.point)
            );
          });
          total +=
            (values.reduce((n, x) => n + x, 0) / values.length) * 0.8 + Math.min(...values) * 0.2;
        }
        return { option, value: total };
      })
      .sort((a, b) => b.value - a.value);
    if (candidates.length) {
      const near = candidates.filter((c) => c.value >= candidates[0].value - context.ante * 0.1);
      return near[Math.min(near.length - 1, Math.floor(random() * near.length))].option;
    }
  }
  return options[random() < 0.85 ? 0 : Math.floor(random() * options.length)];
}
export function thinkTime(random = Math.random): number {
  return 6500 + Math.floor(random() * 6500);
}
