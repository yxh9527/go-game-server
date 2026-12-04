import type { TurntableSettings } from "../../core/turntable-types.ts";
export default {
  id: "arcade-mjzl",
  name: "麻将转了",
  kind: "hundred" as const,
  roomTypes: [56],
  confRoomType: 56,
  defaultConfigId: 106,
  minBet: 100,
  maxBet: 100000000,
  betSeconds: 20,
  nextRoundSeconds: 1,
} satisfies TurntableSettings;
