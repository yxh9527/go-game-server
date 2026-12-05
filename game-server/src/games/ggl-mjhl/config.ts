import reelProfile from "./reel-config";
import type { ScratchSettings } from "../../core/scratch/types";
export default {
  id: "ggl-mjhl",
  name: "麻将胡了",
  kind: "slots" as const,
  roomTypes: [61],
  confRoomType: "mjhl",
  gameName: "刮刮乐",
  title: "麻将胡了",
  defaultConfigId: 6101,
  defaultRoomIndex: 26,
  defaultMaxBet: 100000000,
  ticketKind: "ggl1",
  winSymbol: 1,
  reelProfile,
  winMultipliers: Object.freeze([
    0.5, 1, 2, 3, 5, 8, 10, 15, 20, 30, 50, 100, 150, 200, 300, 500, 1000, 2000, 5000, 10000,
  ]),
  denominations: Object.freeze([100, 200, 500, 1000, 2000, 3000, 5000, 10000]),
} satisfies ScratchSettings;
