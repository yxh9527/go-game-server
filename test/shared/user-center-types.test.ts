import assert from "node:assert/strict";
import test from "node:test";
import { projectUserCenter } from "../../shared/user-center.ts";
import { userCenterMatch } from "../../shared/user-center-matches.ts";
import type {
  UserCenterRecord,
  UserCenterSource,
  UserCenterQuery,
  TournamentDisplayState,
} from "../../shared/user-center-types.ts";

test("room projection preserves zero aggregate values and server paging without mutating settled source rows", () => {
  const first: UserCenterRecord = {
    id: "one",
    userId: 42,
    agentId: 7,
    currency: "CNY",
    roomType: 19,
    roomId: 700000,
    inning: 1,
    endedAt: 2000,
    effectiveBet: 100,
    net: 20,
    players: [{ uid: 42, score: 20 }],
  };
  const second: UserCenterRecord = {
    ...first,
    id: "two",
    inning: 2,
    endedAt: 3000,
    net: -20,
    players: [{ uid: 42, score: -20 }],
    aggregate: { net: 0, totalHands: 2, manualBetNum: 0, effectiveBet: 0, startedAt: 1000 },
  };
  const source: UserCenterSource = {
    records: [first, second, { ...first, id: "foreign", agentId: 8, net: 999 }],
    total: 12,
    totalScore: 0,
    paged: true,
  };
  const query: UserCenterQuery & { kind: "battles" } = {
    kind: "battles",
    userId: 42,
    agentId: 7,
    currency: "CNY",
    roomType: 19,
    page: 5,
    size: 2,
    startTime: 1000,
    endTime: 4000,
    sortDesc: true,
  };
  const original = structuredClone(source),
    result = projectUserCenter(source, query);
  assert.equal(result.totalSize, 12);
  assert.equal(result.totalScore, 0);
  assert.equal(result.infoList.length, 1);
  const room = result.infoList[0];
  assert.equal(room.currentScore, 0);
  assert.equal(room.totalStream, 0);
  assert.equal(room.manualBetNum, 0);
  assert.equal(room.totalHands, 2);
  assert.deepEqual(source, original);
});

test("competition projection counts confirmed own rewards and refunds while excluding pending and mismatched receipts", () => {
  const state: TournamentDisplayState = {
    registrations: {
      42: {
        userId: 42,
        name: "owner",
        rank: 1,
        status: "paid",
        receipt: { paidGold: 100, paidService: 10 },
        reentries: [{ receipt: { paidGold: 50, paidService: 5 }, refund: { refunded: 55 } }],
      },
      43: { userId: 43, rank: 2, status: "paid" },
      44: { userId: 44, rank: 3, status: "pending" },
    },
    prizes: [
      {
        status: "paid",
        plan: { userId: 42, kind: "money", currency: "CNY", amount: 200 },
        receipt: { currency: "CNY", amount: 200 },
      },
      { status: "pending", plan: { userId: 42, kind: "money", currency: "CNY", amount: 999 } },
      {
        status: "paid",
        plan: { userId: 42, kind: "money", currency: "CNY", amount: 500 },
        receipt: { currency: "CNY", amount: 100 },
      },
      {
        status: "paid",
        plan: { userId: 42, kind: "money", currency: "USD", amount: 300 },
        receipt: { currency: "USD", amount: 300 },
      },
      {
        status: "paid",
        plan: { userId: 42, kind: "ticket", currency: "CNY", amount: 2 },
        receipt: { currency: "CNY", amount: 2 },
      },
      {
        status: "paid",
        plan: { userId: 43, kind: "money", currency: "CNY", amount: 500 },
        receipt: { currency: "CNY", amount: 500 },
      },
    ],
  };
  const original = structuredClone(state),
    result = userCenterMatch(
      {
        id: 9,
        agent_id: 7,
        currency: "CNY",
        state: 3,
        start_time: 1800000000000,
        end_time: 1800000010000,
      },
      state,
      {
        kind: "match",
        userId: 42,
        agentId: 7,
        currency: "CNY",
        roomId: 9,
        startTime: 1799999990000,
        endTime: 1800000020000,
      },
    )!;
  assert.equal(result.rewardAmount, 200);
  assert.equal(result.ticketNum, 2);
  assert.equal(result.net, 90);
  assert.equal(result.MTTUserRanks.length, 2);
  assert.deepEqual(state, original);
});
