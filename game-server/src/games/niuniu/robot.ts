import type { NiuniuRoomRules } from "./types.ts";
import type { NiuHand } from "./hand.ts";
import type { CardOpponent, SampledDeal } from "../../core/robot-cards.ts";
import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { evaluate, compareHands } = await rel<typeof import("./hand.ts")>(
  import.meta.url,
  "./hand.ts",
  v,
);
const { humanCards, sampleDeals } = await rel<typeof import("../../core/robot-cards.ts")>(
  import.meta.url,
  "../../core/robot-cards.ts",
  v,
);
interface DecisionHand {
  rules: NiuniuRoomRules;
  laiZi: number;
  bankerUid: number;
  bankerMultiple: number;
  players: { uid: number; bot?: boolean; hole?: number[] }[];
}
export interface NiuniuDecisionContext {
  hand: object;
  uid: number;
  rules: NiuniuRoomRules;
  laiZi: number;
  opponents: CardOpponent[];
  bankerUid: number;
  point: number;
  ante: number;
  bankerMultiple: number;
}
export interface NiuniuChoice {
  cards: readonly number[];
  grabMax?: number;
  multiples?: readonly number[];
  phase: string;
  auto?: { grab?: number; multiple?: number } | null;
  context?: NiuniuDecisionContext | null;
}
const ranks = new WeakMap<SampledDeal, NiuHand[]>();
export function decisionContext(
  table: { hand?: DecisionHand | null; ante: number },
  actor: { uid: number; openingPoint: number },
): NiuniuDecisionContext {
  const hand = table.hand;
  if (!hand) throw new Error("Niuniu robot decision requires an active hand");
  return {
    hand,
    uid: actor.uid,
    rules: hand.rules,
    laiZi: hand.laiZi,
    opponents: humanCards(hand.players, actor.uid),
    bankerUid: hand.bankerUid,
    point: actor.openingPoint,
    ante: table.ante,
    bankerMultiple: hand.bankerMultiple,
  };
}
export function choose(
  { cards, grabMax = 0, multiples = [], phase, auto, context }: NiuniuChoice,
  random = Math.random,
): number | undefined {
  if (auto)
    return phase === "grab"
      ? Math.max(0, Math.min(grabMax, Number(auto.grab)))
      : multiples.filter((n) => n <= Number(auto.multiple)).at(-1) || multiples[0];
  if (!["grab", "bet"].includes(phase)) return 0;
  let edge = 0,
    confidence = 0.5;
  if (context?.rules && context.opponents.length) {
    const deals = sampleDeals({
      ...context,
      visible: cards,
      size: 5,
      deckSize: context.rules.playMode === 7 ? 55 : 52,
      samples: context.rules.playMode === 7 ? 16 : 48,
    });
    let observations = 0,
      wins = 0;
    for (const deal of deals) {
      let rated = ranks.get(deal);
      if (!rated) {
        rated = [deal.own, ...deal.rivals].map((c) => evaluate(c, context.rules, context.laiZi));
        ranks.set(deal, rated);
      }
      for (let i = 0; i < context.opponents.length; i++) {
        if (phase === "bet" && context.opponents[i].uid !== context.bankerUid) continue;
        const won = compareHands(rated[0], rated[i + 1]) > 0;
        edge += won ? rated[0].belv : -rated[i + 1].belv;
        wins += Number(won);
        observations++;
      }
    }
    if (observations) {
      edge /= observations;
      confidence = wins / observations;
    }
  } else {
    const faces = cards.filter((c) => c >= 52 || c % 13 >= 9).length;
    confidence = cards.length
      ? Math.min(0.9, 0.18 + faces * 0.12 + cards.filter((c) => c >= 52).length * 0.15)
      : 0.3;
    edge = confidence - 0.5;
  }
  if (phase === "grab") {
    if (edge <= 0 || confidence < 0.52 || !grabMax) return 0;
    return Math.max(
      1,
      Math.min(grabMax, Math.ceil(grabMax * Math.min(1, confidence + (random() - 0.5) * 0.15))),
    );
  }
  if (!multiples.length) return 0;
  if (edge <= 0) return multiples[0];
  const cap = context
    ? (context.point * (confidence >= 0.85 ? 0.65 : 0.3)) /
      Math.max(1, context.ante * context.bankerMultiple * (context.rules.playMode === 7 ? 10 : 4))
    : Infinity;
  const allowed = multiples.filter((n) => n <= cap),
    choices = allowed.length ? allowed : [multiples[0]];
  const index = Math.min(
    choices.length - 1,
    Math.floor((confidence + (random() - 0.5) * 0.12) * choices.length),
  );
  return choices[Math.max(0, index)];
}
