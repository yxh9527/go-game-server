import { rel } from "../../rel.ts";
import reelProfile from "./reel-config.ts";
import type { ScratchSettings } from "../ggl-core/entry-types.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { DENOMINATIONS, WIN_MULTIPLIERS } = await rel<typeof import("../ggl-core/rules.ts")>(
  import.meta.url,
  "../ggl-core/rules.ts",
  v,
);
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
