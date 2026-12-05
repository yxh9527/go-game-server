import assert from "node:assert/strict";
import test from "node:test";
import { nativeHistory as zjhHistory } from "../../../game-server/src/games/zjh/history";
import { nativeHistory as mahjongHistory } from "../../../game-server/src/games/mahjong/history";
import { nativeHistory as blackjackHistory } from "../../../game-server/src/games/blackjack/history";
import type {
  NativeCaptureHand,
  NativeHistoryPlayer,
  NativeHistoryRecord,
  NativeHistoryContext,
} from "../../../shared/native-history-types";
import type { NormalizedHistoryQuery } from "../../../shared/history-types";

test("native capture clones accepted event and player snapshots while removing original private event fields", () => {
  const table = { roomId: 700000, roomType: 25, currentInning: 1, ante: 100 };
  const hand: NativeCaptureHand = {
    pot: 200,
    players: [{ uid: 42, openingPoint: 1000 }],
    events: [
      {
        uid: 42,
        operationType: 6,
        bet: 100,
        cards: [1, 2, 3],
        hole: [1, 2, 3],
        handCards: [1, 2, 3],
        metadata: { accepted: true },
      },
    ],
  };
  const players: NativeHistoryPlayer[] = [
    { uid: 42, pos: 0, score: 100, handPais: [1, 2, 3], userName: "original" },
  ];
  const originalHand = structuredClone(hand),
    originalPlayers = structuredClone(players);
  const snapshot = zjhHistory.capture(table, hand, players, 42)!;
  assert.equal(snapshot.row.excellentGame, true);
  assert.equal(snapshot.row.firstGameList[0].openingPoint, 1000);
  assert.equal(snapshot.events![0].cards, undefined);
  assert.equal(snapshot.events![0].hole, undefined);
  assert.equal(snapshot.events![0].handCards, undefined);
  assert.equal(snapshot.events![0].nickName, "original");
  assert.deepEqual(hand, originalHand);
  assert.deepEqual(players, originalPlayers);
  players[0].handPais![0] = 50;
  assert.deepEqual(snapshot.row.firstGameList[0].handPais, [1, 2, 3]);
  assert.equal(mahjongHistory.capture({ ...table, roomType: 26 }, hand, players, 42), null);
  assert.equal(blackjackHistory.capture({ ...table, roomType: 31 }, hand, players, 42), null);
});

test("older native range lookup retains latest total and original room rules after rejecting foreign rows", async () => {
  function record(inning: number): NativeHistoryRecord {
    return {
      userId: 42,
      agentId: 7,
      currency: "CNY",
      roomId: 700000,
      roomType: 25,
      inning,
      endedAt: inning * 1000,
      room: { ante: 100 },
      detail: {
        nativeHistory: {
          ante: 100,
          row: {
            gameRoomId: 700000,
            currentInningNum: inning,
            firstGameList: [{ uid: 42, score: 10, userName: "original" }],
            excellentGame: false,
          },
        },
      },
    };
  }
  const latest = record(20),
    older = record(1),
    original = structuredClone(older),
    requests: NormalizedHistoryQuery[] = [];
  const ctx: NativeHistoryContext = {
    table: { roomId: 700000, roomType: 25, agentId: 7, ante: 999, createdAt: Date.now() - 1000 },
    session: { userId: 42, agentId: 7, currency: "CNY" },
    runtime: {
      gateway: {
        async getUserCenter(query: NormalizedHistoryQuery) {
          requests.push(query);
          return {
            records: requests.length === 1 ? [latest] : [older, { ...record(2), userId: 99 }],
          };
        },
      },
    },
  };
  const result = await zjhHistory.query(ctx, { beginNum: 0, endNum: 1 });
  assert.ok("playBackList" in result);
  assert.ok(result.playBackList);
  assert.equal(result.totalNum, 20);
  assert.equal(result.ante, 100);
  assert.deepEqual(
    result.playBackList.map((row) => row.currentInningNum),
    [1],
  );
  assert.equal(requests.length, 2);
  assert.equal(requests[1].inningFrom, 1);
  assert.equal(requests[1].inningTo, 2);
  assert.equal(requests[1].sortDesc, false);
  assert.equal(requests[1].size, 20);
  assert.deepEqual(older, original);
});
