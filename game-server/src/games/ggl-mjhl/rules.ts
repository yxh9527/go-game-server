import { lotteryReelTickets } from "../../core/scratch/ticket-rules";
import type { ScratchCandidatePlan } from "../../core/scratch/ticket-rules";

export const mahjongCandidates: ScratchCandidatePlan = (draw) => [
  draw("natural"),
  draw("win", (multiplier) => multiplier > 1),
  draw("lose", (multiplier) => multiplier < 1),
];

export default lotteryReelTickets(mahjongCandidates);
