import reelProfile from "./reel-config";
import type { ScratchSettings } from "../ggl-core/entry-types";
import { DENOMINATIONS, WIN_MULTIPLIERS } from "../ggl-core/rules";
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
  maskSize: 20,
  reelProfile,
  winMultipliers: WIN_MULTIPLIERS,
  denominations: DENOMINATIONS,
} satisfies ScratchSettings;
