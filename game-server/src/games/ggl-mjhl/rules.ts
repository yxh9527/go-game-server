import { countedSymbolFace, hitCountPrizes, reelTickets } from "../../core/scratch/ticket-rules";
import type { ScratchCandidatePlan } from "../../core/scratch/ticket-rules";

export const mahjongCandidates: ScratchCandidatePlan = (draw) => [
  draw("natural"),
  draw("win", (multiplier) => multiplier > 1),
  draw("lose", (multiplier) => multiplier < 1),
];

export default reelTickets(
  countedSymbolFace(20, 1, 10),
  hitCountPrizes({ big: 20, huge: 35, super: 50 }),
  mahjongCandidates,
);
