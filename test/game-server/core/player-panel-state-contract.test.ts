import assert from "node:assert/strict";
import test from "node:test";
import type {
  RoomPanelTable,
  PanelResult,
} from "../../../game-server/src/core/player-panel-types.ts";
import {
  recordRoomPlayerHand,
  roomPlayerPanelRecords,
  playerPanelHandRow,
} from "../../../game-server/src/core/player-panel-records.ts";

test("a settled panel snapshot copies public game details and reveals private cards only to their owner", () => {
  const table: RoomPanelTable = {
    roomId: 700000,
    roomType: 19,
    currentInning: 1,
    members: [
      { uid: 7, hole: [1, 2] },
      { uid: 8, hole: [3, 4] },
    ],
    hand: {
      statsPlayers: [
        { uid: 7, hole: [1, 2] },
        { uid: 8, hole: [3, 4] },
      ],
      board: [5, 6, 7],
    },
  };
  const results: PanelResult[] = [
    { uid: 7, score: 10, showCards: [], evalResult: { rank: 1 } },
    { uid: 8, score: -10, showCards: [] },
  ];
  recordRoomPlayerHand(table, results);
  const records = table.playerPanelHands!,
    snapshot = records.get(1)!;
  (results[0].evalResult as { rank: number }).rank = 99;
  table.hand!.statsPlayers![0].hole = [50, 51];
  recordRoomPlayerHand(table, [{ uid: 7, score: 999 }]);
  assert.equal(records.get(1), snapshot);
  assert.deepEqual(snapshot.players[0].evalResult, { rank: 1 });
  assert.deepEqual(snapshot.players[0].handPais, [1, 2]);
  const record = roomPlayerPanelRecords(table, 8)[0];
  const row = playerPanelHandRow(record, 7);
  assert.ok(Array.isArray(row.firstGameList));
  assert.deepEqual(row.firstGameList.find((player) => player.uid === 7)!.handPais, [1, 2]);
  assert.deepEqual(row.firstGameList.find((player) => player.uid === 8)!.handPais, [-1, -1]);
});
