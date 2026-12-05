import type { BaccaratSettings } from "./types";

const publicTable = { tableOwner: false, playerBanker: true, robots: true };

export default {
  id: "baccarat",
  name: "百人百家乐",
  kind: "hundred" as const,
  roomTypes: [58],
  defaultPlayMode: 0,
  confRoomType: "brbjl",
  gameName: "百人百家乐",
  decks: 8,
  cutIndex: 326,
  reshuffleAt: 30,
  defaultConfigId: 5803,
  defaultMaxBet: 100000000,
  tickCycle: 8,
  timedPhases: [
    { state: 2, cycle: 0, seconds: 25 },
    { state: 3, cycle: 3, seconds: 1 },
    { state: 4, cycle: 4, seconds: 6 },
    { state: 6, cycle: 6, seconds: 3 },
    { state: 7, cycle: 7, seconds: 1 },
    { state: 0, cycle: 8, seconds: 1 },
  ],
  odds: {
    1: 1,
    2: 0.95,
    3: 8,
    4: 11,
    5: 11,
    6: 12,
    7: 6,
    8: 30,
    9: 0.09,
  },
  // Protocol prices are net odds multiplied by 100, not returned stakes.
  sideOdds: { 6: [12, 20], 7: [6, 15], 8: [30, 40, 100] },
  modes: {
    0: { ...publicTable, name: "经典百家乐", betSeconds: 25 },
    1: { ...publicTable, name: "共咪百家乐", betSeconds: 20 },
    2: { ...publicTable, name: "极速百家乐", betSeconds: 15 },
    // Six deal tweens spaced 0.75s apart must finish before betting opens.
    3: { ...publicTable, name: "明牌百家乐", betSeconds: 25, openingDeal: { state: 1, cycle: 1, seconds: 5 } },
    4: { tableOwner: true, playerBanker: false, robots: false, name: "包桌百家乐", betSeconds: 20 },
  },
  peekSeconds: 16,
  brightPeekSeconds: 10,
  supplyPeekSeconds: 8,
  settleSeconds: 10,
  // Original shuffle spine plus reveal/burn (up to ten cards) takes >14s.
  shuffleSeconds: 16,
  bankerAreas: [
    [1, 2, 3, 9],
    [4, 5, 6, 7, 8],
  ],
  ownerDefaults: { betTime: 20, peekTime: 10, dealer: 223, bg: 1 },
  ownerMinBalance: 50000,
  ownerActiveBetAreas: [1, 2],
  ownerBetTimes: [10, 15, 20, 30],
  ownerPeekTimes: [-1, 5, 10, 15],
  ownerPeekFinishMs: 1500,
  ownerOnlyBet: true,
  ownerCanFlyWithBets: false,
  ownerShuffleAfterHands: 30,
  ownerAppearanceCooldownSeconds: 600,
  ownerAppearance: {
    dealerRanges: [
      [1, 30],
      [101, 130],
      [201, 232],
    ],
    bgRange: [1, 18],
  },
} satisfies BaccaratSettings;
