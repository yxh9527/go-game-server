import type { TurntableSettings } from "../../core/hundred/turntable/types";
import { initialWays } from "../../core/hundred/turntable/rules";
export default {
  id: "arcade-fqzs",
  name: "飞禽走兽",
  kind: "hundred" as const,
  roomTypes: [55],
  defaultPlayMode: 0,
  initialWays,
  confRoomType: 55,
  defaultConfigId: 105,
  profile: {
    key: "fqzs",
    outer: Array.from({ length: 24 }, (_, i) => (i % 4) + 1),
    inner: [3, 1, 2].flatMap((value) => Array<number>(8).fill(value)),
    odds: [
      ...Array<number>(12).fill(11),
      ...Array<number>(3).fill(2),
      ...Array<number>(12).fill(0.09),
      ...Array<number>(3).fill(0.5),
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
