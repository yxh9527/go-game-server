import type { TurntableSettings } from "../../core/hundred/turntable/types";
import { initialWays } from "../../core/hundred/turntable/rules";
export default {
  id: "arcade-qwby",
  name: "趣味捕鱼",
  kind: "hundred" as const,
  roomTypes: [57],
  defaultPlayMode: 0,
  initialWays,
  confRoomType: 57,
  defaultConfigId: 107,
  profile: {
    key: "qwby",
    outer: [1, 4, 3, 4, 3, 4, 2, 4, 3, 4, 3, 4, 2, 4, 3, 4, 3, 4, 2, 4, 3, 4, 3, 4],
    inner: [3, ...Array<number>(11).fill(1), 3, ...Array<number>(11).fill(2)],
    odds: [
      51.36, 16.45, 5.54, 3.36, 51.36, 16.45, 5.54, 3.36, 287, 95, 35, 23, 1.18, 1.18, 11, 0.01,
      0.06, 0.18, 0.29, 0.01, 0.06, 0.18, 0.29, 0.003, 0.01, 0.02, 0.04, 0.84, 0.84, 0.09,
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
