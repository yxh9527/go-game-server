import { createHash } from "node:crypto";
import { compileReels, type ReelRandom } from "../slots/reels";
import type { ScratchSettings } from "./types";

type PrizeConfig = Pick<ScratchSettings, "winSymbol" | "winMultipliers">;
export type ScratchDrawConfig = PrizeConfig & Pick<ScratchSettings, "reelProfile" | "denominations">;

export interface ScratchPrize {
  huCount: number;
  multiplier: number;
  prizeTier: "NONE" | "NORMAL" | "BIG" | "HUGE" | "SUPER";
}
interface CountedFace {
  readonly size: number;
  valid(symbol: unknown): boolean;
  hits(mask: unknown, winning: number): number;
}
interface CountSchedule {
  multiplier(hits: number, schedule: readonly number[]): number;
  evaluate(hits: number, schedule: readonly number[]): ScratchPrize;
}
interface ScratchCandidate extends ScratchPrize {
  id: ScratchCandidateId;
  mode: ScratchCandidateMode;
  faceValue: number;
  winAmount: number;
  huMask: readonly number[];
  stops: readonly number[];
  reelVersion: string;
}
type DrawCandidate = (id: ScratchCandidateId, accepts?: (multiplier: number) => boolean) => Readonly<ScratchCandidate>;
export type ScratchCandidatePlan = (draw: DrawCandidate) => readonly Readonly<ScratchCandidate>[];
const modeById = { natural: "NATURAL", win: "PLAYER_WIN", lose: "PLAYER_LOSE" } as const;
export type ScratchCandidateId = keyof typeof modeById;
export type ScratchCandidateMode = (typeof modeById)[ScratchCandidateId];
export interface ScratchTicketRules {
  evaluate(mask: unknown, config: PrizeConfig): ScratchPrize;
  drawNatural(config: ScratchDrawConfig, rng?: ReelRandom): readonly number[];
  prepareCandidates(config: ScratchDrawConfig, faceValue: number, rng?: ReelRandom): () => readonly Readonly<ScratchCandidate>[];
}

export function countedSymbolFace(size: number, min: number, max: number): CountedFace {
  const valid = (symbol: unknown): symbol is number =>
    typeof symbol === "number" && Number.isInteger(symbol) && symbol >= min && symbol <= max;
  return Object.freeze({
    size,
    valid,
    hits(mask: unknown, winning: number) {
      if (!Array.isArray(mask) || mask.length !== size) throw new Error("Invalid scratch ticket symbols");
      let hits = 0;
      for (const symbol of mask) {
        if (!valid(symbol)) throw new Error("Invalid scratch ticket symbols");
        if (symbol === winning) hits++;
      }
      return hits;
    },
  });
}

export function hitCountPrizes({ big, huge, super: top }: { big: number; huge: number; super: number }): CountSchedule {
  const multiplier = (hits: number, schedule: readonly number[]) => hits ? schedule[hits - 1] : 0;
  return Object.freeze({
    multiplier,
    evaluate(huCount: number, schedule: readonly number[]): ScratchPrize {
      const value = multiplier(huCount, schedule);
      if (!Number.isFinite(value) || value < 0) throw new Error("Invalid scratch multiplier");
      const prizeTier = !huCount ? "NONE" : value >= top ? "SUPER" : value >= huge ? "HUGE" : value >= big ? "BIG" : "NORMAL";
      return { huCount, multiplier: value, prizeTier };
    },
  });
}

/** Rules generate private proposals. Only the ticket authority chooses and owns a paid result. */
export function reelTickets(face: CountedFace, pay: CountSchedule) {
  const evaluate = (mask: unknown, config: PrizeConfig) =>
    pay.evaluate(face.hits(mask, config.winSymbol), config.winMultipliers);
  return (plan: ScratchCandidatePlan): ScratchTicketRules => Object.freeze({
    evaluate,
    drawNatural(config: ScratchDrawConfig, rng?: ReelRandom) {
      return compileReels(config.reelProfile, config.winSymbol).sample(rng).symbols;
    },
    prepareCandidates(config: ScratchDrawConfig, faceValue: number, rng?: ReelRandom) {
      const { reelProfile: profile, winSymbol, denominations } = config;
      const winMultipliers = Object.isFrozen(config.winMultipliers) ? config.winMultipliers : config.winMultipliers.slice();
      if (!denominations.includes(faceValue)) throw new Error("Invalid scratch denomination");
      if (winMultipliers.length !== face.size || winMultipliers.some((m) => m < 0 || !Number.isSafeInteger(faceValue * m)))
        throw new Error("Invalid scratch payout schedule");
      if (!profile || !Array.isArray(profile.strips) || profile.rows * profile.strips.length !== face.size ||
          profile.strips.some((strip) => !Array.isArray(strip) || strip.some((symbol: unknown) => !face.valid(symbol))))
        throw new Error("Scratch reels must match the ticket face");
      const sampler = compileReels(profile, winSymbol), possible = sampler.distribution();
      if (!possible.has(0) || !possible.has(face.size))
        throw new Error("Scratch reels must support no prize and the advertised top prize");
      const version = createHash("sha256").update(JSON.stringify({ profile, winMultipliers, winSymbol })).digest("hex");
      const prizeConfig = { winSymbol, winMultipliers };
      const draw: DrawCandidate = (id, accepts) => {
        const spin = accepts
          ? sampler.sampleWhere((hits) => accepts(pay.multiplier(hits, winMultipliers)), rng)
          : sampler.sample(rng);
        const prize = evaluate(spin.symbols, prizeConfig);
        return Object.freeze({
          id, mode: modeById[id], faceValue, winAmount: faceValue * prize.multiplier,
          ...prize, huMask: spin.symbols, stops: spin.stops, reelVersion: version,
        });
      };
      return () => Object.freeze(plan(draw));
    },
  });
}

// Paid tickets from either release must use the same authority face and prize
// decoder. The private proposal plan and reel profile are game-release inputs.
export const lotteryReelTickets = reelTickets(
  countedSymbolFace(20, 1, 10),
  hitCountPrizes({ big: 20, huge: 35, super: 50 }),
);
