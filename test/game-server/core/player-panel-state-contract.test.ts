import assert from "node:assert/strict";
import test from "node:test";
import type {
  RoomPanelTable,
  PanelResult,
} from "../../../game-server/src/core/history/player-panel-types";
import {
  recordRoomPlayerHand,
  roomPlayerPanelRecords,
  playerPanelHandRow,
} from "../../../game-server/src/core/history/player-panel-records";
import { bindRoomGame } from "../../../game-server/src/game-release";
import holdem from "../../../game-server/src/games/holdem/index";
import blackjack from "../../../game-server/src/games/blackjack/index";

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
  bindRoomGame(table, holdem);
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
  const row = playerPanelHandRow(holdem.playerPanel[19], record, 7);
  assert.ok(Array.isArray(row.firstGameList));
  assert.deepEqual(row.firstGameList.find((player) => player.uid === 7)!.handPais, [1, 2]);
  assert.deepEqual(row.firstGameList.find((player) => player.uid === 8)!.handPais, [-1, -1]);
});

test("blackjack displays the last settled dealer hand separately from the player results", () => {
  const dealer = [{ cards: [7, 8], score: 17 }];
  const table: RoomPanelTable = { roomId: 701, roomType: 31, currentInning: 1, hand: {
    actionList: [
      { banker: true, handResults: [{ cards: [7] }] },
      { banker: true, handResults: dealer },
      { handResults: [{ cards: [9, 10] }] },
    ],
  } };
  bindRoomGame(table, blackjack);
  recordRoomPlayerHand(table, [{ uid: 42, score: 10, handResults: [{ cards: [9, 10] }] }]);
  dealer[0].cards.pop();
  const record = roomPlayerPanelRecords(table, 42)[0];
  const row = playerPanelHandRow(blackjack.playerPanel[31], record, 42);
  assert.ok("innerPlayerList" in row);
  assert.deepEqual(row.innerPlayerList[0].handResults, [{ cards: [7, 8], score: 17 }]);
  assert.equal(row.innerPlayerList[0].banker, true);
  assert.equal(row.innerPlayerList[1].uid, 42);
  assert.deepEqual(JSON.parse(row.firstGameList).map((p: { uid: number }) => p.uid), [42]);
});
