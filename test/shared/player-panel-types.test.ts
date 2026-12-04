import assert from "node:assert/strict";
import test from "node:test";
import {
  playerPanelStatistics,
  playerPanelPersistedRecords,
  projectPlayerNotes,
  playerPanelWindows,
} from "../../shared/player-panel.ts";
import type { PanelStatisticsRecord, PlayerNote } from "../../shared/player-panel-types.ts";

test("incomplete statistics keep observed cash totals but leave behavior and lifetime counters unavailable", () => {
  const now = Date.UTC(2026, 10, 30, 18),
    window = playerPanelWindows(now);
  const record: PanelStatisticsRecord = {
    id: "one",
    userId: 7,
    roomId: 700000,
    roomType: 24,
    inning: 1,
    endedAt: now,
    net: 120,
    detail: {
      nativeHistory: {
        row: { gameRoomId: 700000, currentInningNum: 1 },
        seatChoiceBehavior: {
          version: 1,
          playerId: 7,
          known: true,
          betOpportunity: true,
          manualBet: true,
          aboveMinimumBet: false,
          manualGrab: false,
          positiveGrab: false,
        },
      },
    },
  };
  const rows = [
    record,
    { ...record, id: "older", endedAt: window.sevenDays - 1, net: 999 },
    { ...record, userId: 8, net: 888 },
  ];
  const partial = playerPanelStatistics(rows, {
    targetId: 7,
    roomId: 700000,
    roomType: 24,
    now,
    complete: false,
  });
  assert.equal(partial.totalHands, "--");
  assert.equal(partial.manualBetHands, undefined);
  assert.equal(partial.netWinHands, undefined);
  assert.equal(partial.joinPercent, "--");
  assert.deepEqual(partial.tableMateRateList, []);
  assert.equal(partial.oneWeekHands, 1);
  assert.equal(partial.todayScore, 120);
  assert.equal(partial.oneWeekScore, 120);
  const dto = playerPanelPersistedRecords([record])[0];
  assert.equal(Reflect.has(dto, "manualBetHands"), false);
  assert.equal(dto.behaviorVersion, 3);
  assert.deepEqual(dto.seatChoices, {
    betOpportunity: true,
    manualBet: true,
    aboveMinimumBet: false,
    manualGrab: false,
    positiveGrab: false,
  });
  assert.equal(Reflect.has(dto, "detail"), false);
});

test("different viewers project independent remarks without traversing unrelated protocol objects", () => {
  const source = {
    uid: 1,
    userList: [
      { uid: 7, userName: "original", userInfo: { uid: 7, name: "original", remarkName: "" } },
    ],
    detail: { uid: 7, userName: "private record" },
  };
  const original = structuredClone(source);
  const firstNotes = new Map<number, PlayerNote>([[7, { remarkName: "first", mark: 1 }]]);
  const secondNotes = new Map<number, PlayerNote>([[7, { remarkName: "second", mark: 2 }]]);
  const first = projectPlayerNotes(source, firstNotes),
    second = projectPlayerNotes(source, secondNotes);
  assert.equal(first.userList[0].userName, "first");
  assert.equal(second.userList[0].userName, "second");
  assert.equal(first.userList[0].userInfo.name, "original");
  assert.equal(first.detail, source.detail);
  assert.equal(first.detail.userName, "private record");
  assert.deepEqual(source, original);
  assert.equal(projectPlayerNotes(source, new Map()), source);
});
