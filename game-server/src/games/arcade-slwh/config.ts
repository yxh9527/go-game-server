import type { TurntableSettings } from "../../core/turntable-types.ts";
export default {
  id: "arcade-slwh",
  name: "森林舞会",
  kind: "hundred" as const,
  roomTypes: [54],
  confRoomType: 54,
  defaultConfigId: 104,
  minBet: 100,
  maxBet: 100000000,
  betSeconds: 20,
  nextRoundSeconds: 1,
} satisfies TurntableSettings;
