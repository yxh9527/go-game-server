import assert from "node:assert/strict";
import test from "node:test";
import { captureHoldemReplay, queryHoldemReplay } from "../../shared/holdem-replay-store";
import { recordHand } from "../../cache/holdem/history";
import type {
  ReplayCaptureTable,
  DevelopmentReplayHand,
  ReplayCaptureResult,
  ReplayReadRuntime,
  ReplaySourceRecord,
} from "../../shared/types";

function fixture() {
  const table: ReplayCaptureTable = {
    roomId: 700019,
    roomType: 19,
    currentInning: 5,
    smallBlind: 5,
    bigBlind: 10,
    forceShowCard: true,
    members: [
      { uid: 42, hole: [1, 2], pos: 0 },
      { uid: 43, hole: [3, 4], pos: 1 },
    ],
  };
  const hand: DevelopmentReplayHand = {
    board: [10, 11, 12],
    pot: 40,
    participants: table.members,
    replayActions: [{ uid: 43, gameState: 4, operationType: 7, replayOrder: 1, cards: [3, 4] }],
    replayEvents: [
      { uid: 43, gameState: 4, operationType: 7, replayOrder: 1, cards: [3, 4, 10, 11, 12] },
    ],
  };
  const results: ReplayCaptureResult[] = [
    { uid: 42, score: 20, insuranceBet: 25, insuranceProfit: 50, showCards: [1, 2] },
    { uid: 43, score: -20, showCards: [] },
  ];
  return { table, hand, results };
}

test("production capture keeps the owner view while development preserves its room disclosure setting", () => {
  const { table, hand, results } = fixture(),
    original = structuredClone(hand);
  const captured = captureHoldemReplay(table, hand, results, 42)!;
  recordHand(table, hand, results);
  assert.equal(captured.forceShowCard, false);
  assert.equal(table.history![0].forceShowCard, true);
  assert.deepEqual(captured.firstGameList[0].showCards, [1, 2]);
  assert.equal(captured.firstGameList[0].insuranceBet, 25);
  assert.equal(captured.firstGameList[0].insuranceProfit, 50);
  assert.equal(captured.firstGameList[0].winInsurance, 50);
  assert.equal(captured.firstGameList[0].totalInsuranceAmount, 25);
  assert.equal(captured.firstGameList[0].winInsuranceScore, 50);
  assert.deepEqual(captured.firstGameList[1].cards, [-1, -1, 10, 11, 12]);
  assert.equal(captured.firstGameList[1].operateList![0].cards, undefined);
  assert.equal(captured.roundEvents![0].cards, undefined);
  assert.deepEqual(captured.roundEvents![0].board, [10, 11, 12]);
  assert.deepEqual(hand, original);
  hand.board![0] = 50;
  table.members![0].hole![0] = 51;
  assert.deepEqual(captured.firstGameList[0].cards, [1, 2, 10, 11, 12]);
});

test("authorized replay formatting excludes other agents, currencies and game types without changing source rows", async () => {
  const { table, hand, results } = fixture(),
    replay = captureHoldemReplay(table, hand, results, 42)!;
  const own: ReplaySourceRecord = {
    userId: 42,
    agentId: 7,
    currency: "CNY",
    roomId: 700019,
    roomType: 19,
    inning: 5,
    detail: { replay },
  };
  const foreign = structuredClone(replay);
  foreign.firstGameList[0].userName = "foreign marker";
  const rows: ReplaySourceRecord[] = [
    own,
    ...[{ agentId: 8 }, { currency: "USD" }, { roomType: 25 }, { userId: 43 }].map((patch) => ({
      ...own,
      ...patch,
      detail: { replay: foreign },
    })),
  ];
  const original = structuredClone(rows);
  let reads = 0;
  const runtime: ReplayReadRuntime = {
    gateway: {
      async getUserCenter() {
        reads++;
        return { records: rows };
      },
    },
  };
  const list = await queryHoldemReplay(
    runtime,
    { userId: 42, agentId: 7, currency: "CNY" },
    { roomId: 700019, roomType: 19 },
  );
  assert.equal(list.playBackList.length, 1);
  assert.equal(list.playBackList[0].currentInningNum, 5);
  assert.ok(!JSON.stringify(list).includes("foreign marker"));
  assert.equal(reads, 1);
  assert.equal(runtime.holdemReplayReads!.pending.size, 0);
  assert.equal(runtime.historyQueries!.pending.size, 0);
  assert.deepEqual(rows, original);
});
