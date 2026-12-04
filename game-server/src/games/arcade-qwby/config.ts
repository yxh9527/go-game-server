import type { TurntableSettings } from "../../core/turntable-types.ts";
export default {
  id: "arcade-qwby",
  name: "趣味捕鱼",
  kind: "hundred" as const,
  roomTypes: [57],
  confRoomType: 57,
  defaultConfigId: 107,
  minBet: 100,
  maxBet: 100000000,
  betSeconds: 20,
  nextRoundSeconds: 1,
} satisfies TurntableSettings;
