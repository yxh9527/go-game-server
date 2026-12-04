import reelProfile from "./reel-config";
import type { ScratchSettings } from "../ggl-core/entry-types";
const { DENOMINATIONS, WIN_MULTIPLIERS } = await import("../ggl-core/rules");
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
  maskSize: 20,
  reelProfile,
  winMultipliers: WIN_MULTIPLIERS,
  denominations: DENOMINATIONS,
} satisfies ScratchSettings;
