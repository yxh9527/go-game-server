import type { TurntableSettings } from "../../core/turntable-types.ts";
export default {
  id: "arcade-bcbm",
  name: "奔驰宝马",
  kind: "hundred" as const,
  roomTypes: [53],
  confRoomType: 53,
  defaultConfigId: 103,
  minBet: 100,
  maxBet: 100000000,
  betSeconds: 20,
  nextRoundSeconds: 1,
} satisfies TurntableSettings;
