import type { TurntableSettings } from "../../core/turntable-types.ts";
export default {
  id: "arcade-fqzs",
  name: "飞禽走兽",
  kind: "hundred" as const,
  roomTypes: [55],
  confRoomType: 55,
  defaultConfigId: 105,
  minBet: 100,
  maxBet: 100000000,
  betSeconds: 20,
  nextRoundSeconds: 1,
} satisfies TurntableSettings;
