import type { TurntableSettings } from "../../core/hundred/turntable/types";
import { initialWays } from "../../core/hundred/turntable/rules";
export default {
  id: "arcade-slwh",
  name: "森林舞会",
  kind: "hundred" as const,
  roomTypes: [54],
  defaultPlayMode: 0,
  initialWays,
  confRoomType: 54,
  defaultConfigId: 104,
  profile: {
    key: "slwh",
    outer: [3, 4, 2, 1, 3, 4, 2, 4, 3, 4, 1, 3, 4, 3, 2, 1, 3, 4, 2, 3, 4, 3, 1, 4],
    inner: [3, 2, ...Array<number>(21).fill(1), 2],
    odds: [
      5.85, 5.85, 2.42, 2.42, 71, 71, 35, 35, 143, 143, 71, 71, 0.14, 11, 23, 0.17, 0.17, 0.41,
      0.41, 0.01, 0.01, 0.02, 0.02, 0.006, 0.006, 0.01, 0.01, 7, 0.09, 0.04,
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
