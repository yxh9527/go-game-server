import reelProfile from "./reel-config";
import type { ScratchSettings } from "../../core/scratch/types";
export default {
  id: "ggl-queen",
  name: "赏金女王",
  kind: "slots" as const,
  roomTypes: [63],
  confRoomType: "sjnv",
  gameName: "刮刮乐",
  title: "赏金女王",
  defaultConfigId: 6301,
  defaultRoomIndex: 26,
  defaultMaxBet: 100000000,
  ticketKind: "ggl2",
  winSymbol: 1,
  reelProfile,
  winMultipliers: Object.freeze([
    0.5, 1, 2, 3, 5, 8, 10, 15, 20, 30, 50, 100, 150, 200, 300, 500, 1000, 2000, 5000, 10000,
  ]),
  denominations: Object.freeze([100, 200, 500, 1000, 2000, 3000, 5000, 10000]),
} satisfies ScratchSettings;
