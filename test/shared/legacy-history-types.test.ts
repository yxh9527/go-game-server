import assert from "node:assert/strict";
import test from "node:test";
import { nativeHistorySnapshot } from "../../shared/native-history-snapshot.ts";
import { nativeHistoryDetail, queryGameHistoryDetail } from "../../shared/game-history-detail.ts";
import type {
  NativeHistoryPlayer,
  NativeHistorySnapshot,
} from "../../shared/native-history-types.ts";
import type { ReplayReadRuntime } from "../../shared/holdem-replay-store-types.ts";

test("legacy masking traverses nested arrays while preserving owner holes and the original stored log", () => {
  const peer: NativeHistoryPlayer = {
    uid: 43,
    score: 10,
    showCards: [-1, -1, 8],
    handPais: [6, 7, 8],
    cardTypeId: 7,
    cardTypeInfo: { handCardList: [6, 7, 8] },
    nested: [{ frontCards: [6, 7, 8], child: { handCards: [6, 7, 8] } }],
    operateList: [
      { gameState: 3, cards: [6, 7, 8] },
      { gameState: 4, child: { cards: [6, 7, 8] } },
    ],
  };
  const owner: NativeHistoryPlayer = {
    uid: 42,
    score: -10,
    handPais: [0, 1, 2],
    showCards: [-1, -1, -1],
  };
  const record = {
    userId: 42,
    roomId: 700000,
    roomType: 25,
    inning: 1,
    endedAt: 1000,
    detail: { firstGameList: [owner, peer] },
  };
  const original = structuredClone(record),
    snapshot = nativeHistorySnapshot(record)!;
  assert.equal(snapshot.finalOnly, true);
  assert.equal(snapshot.row.firstGameList[1].cardTypeInfo, undefined);
  assert.equal(snapshot.row.firstGameList[1].cardTypeId, 0);
  assert.deepEqual(snapshot.row.firstGameList[0].handPais, [0, 1, 2]);
  const nested = snapshot.row.firstGameList[1].nested as {
    frontCards: number[];
    child: { handCards: number[] };
  }[];
  assert.deepEqual(nested[0].frontCards, [-1, -1, 8]);
  assert.deepEqual(nested[0].child.handCards, [-1, -1, 8]);
  assert.deepEqual(snapshot.row.firstGameList[1].operateList![0].cards, [-1, -1, 8]);
  assert.equal(nativeHistoryDetail(record), null);
  assert.deepEqual(record, original);
  const niuniu = nativeHistorySnapshot({ ...record, roomType: 24 })!;
  const niuniuOwner = niuniu.row.firstGameList[0];
  assert.notEqual(niuniuOwner.cardTypePokers, niuniuOwner.handPais);
  niuniuOwner.cardTypePokers![0] = 51;
  assert.deepEqual(niuniuOwner.handPais, [0, 1, 2]);
});

test("saved native snapshots retain their identity and detail lookup scopes all original account fields", async () => {
  const saved: NativeHistorySnapshot = {
    row: {
      currentInningNum: 1,
      firstGameList: [{ uid: 42, score: 10 }],
      playerList: [{ uid: 42, score: 10 }],
    },
    ante: 100,
    config: { roomType: "sgya" },
    events: [{ uid: 42, bet: 100 }],
  };
  const own = {
    userId: 42,
    agentId: 7,
    currency: "CNY",
    roomId: 700000,
    roomType: 32,
    inning: 1,
    detail: { nativeHistory: saved },
  };
  assert.equal(nativeHistorySnapshot(own), saved);
  let calls = 0;
  const runtime: ReplayReadRuntime = {
    gateway: {
      async getUserCenter() {
        calls++;
        return {
          records: [
            { ...own, userId: 43 },
            { ...own, agentId: 8 },
            { ...own, currency: "USD" },
            { ...own, roomId: 700001 },
            { ...own, inning: 2 },
            own,
          ],
        };
      },
    },
  };
  const original = structuredClone(own);
  const response = await queryGameHistoryDetail(
    runtime,
    { userId: 42, agentId: 7, currency: "CNY" },
    { roomId: 700000, roomType: 32, inningNum: 1 },
  );
  assert.ok(response);
  assert.equal(response.exploitsInfoMsgs[0].gameInningId, "700000_1");
  const rows: unknown = JSON.parse(response.exploitsInfoMsgs[0].inningResults);
  assert.deepEqual(rows, [{ uid: 42, score: 10 }]);
  assert.equal(calls, 1);
  assert.deepEqual(own, original);
  await assert.rejects(
    queryGameHistoryDetail(
      runtime,
      { userId: 42, agentId: 7, currency: "CNY" },
      { roomId: 0, inningNum: 1 },
    ),
    { status: 400 },
  );
  assert.equal(calls, 1);
  assert.equal(runtime.historyQueries!.pending.size, 0);
});
