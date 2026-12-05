import type { TurntableSettings } from "../../core/hundred/turntable/types";
import { initialWays } from "../../core/hundred/turntable/rules";
export default {
  id: "arcade-bcbm",
  name: "奔驰宝马",
  kind: "hundred" as const,
  roomTypes: [53],
  defaultPlayMode: 0,
  initialWays,
  confRoomType: 53,
  defaultConfigId: 103,
  profile: {
    key: "bcbm",
    outer: [1, 4, 2, 4, 3, 4, 2, 4, 3, 4, 3, 4, 1, 4, 2, 4, 3, 4, 2, 4, 3, 4, 3, 4],
    inner: Array.from({ length: 24 }, (_, i) => 1 + Math.floor(i / 8)),
    odds: [
      35, 17, 11, 5, 35, 17, 11, 5, 35, 17, 11, 5, 2, 2, 2, 0.02, 0.05, 0.09, 0.2, 0.02, 0.05, 0.09,
      0.2, 0.02, 0.05, 0.09, 0.2, 0.5, 0.5, 0.5,
    ],
  },
  minBet: 100,
  maxBet: 100000000,
  betSeconds: 20,
  revealSeconds: 3,
  settleSeconds: 15,
  lowOddsLimits: [{ below: 0.1, minBet: 100 }, { below: 0.01, minBet: 1000 }],
  nextRoundSeconds: 1,
} satisfies TurntableSettings;
