import assert from "node:assert/strict";
import test from "node:test";
import { createRegistry } from "../../../game-server/src/registry";
import { userInfoOf } from "../../../game-server/src/core/room/member";
import { installUserCenter } from "../../../game-server/src/core/history/user-center";
import { projectUserCenter } from "../../../shared/user-center";
import type { GameRuntime } from "../../../shared/types";
import type {
  ReportRuntime,
  ReportTable,
  UserCenterReport,
} from "../../../game-server/src/core/history/user-center-report-types";

test("reports added during an unconfirmed write keep their own batch and never retry the failed original batch", async () => {
  let release!: (receipt: { durable: boolean; stored: number }) => void;
  const batches: (readonly UserCenterReport[])[] = [],
    roomBatches: unknown[][] = [],
    errors: unknown[][] = [];
  const host: GameRuntime = {
    env: "prod",
    registry: createRegistry(),
    wallet: {},
    log: {
      error(...args: unknown[]) {
        errors.push(args);
      },
    },
    gateway: {
      writeRoomHandHistory(batch) {
        roomBatches.push([...batch]);
        return Promise.resolve({ durable: true, indexed: true, stored: batch.length });
      },
      writeUserCenter(batch: readonly UserCenterReport[]) {
        batches.push(batch);
        return batches.length === 1
          ? new Promise((resolve) => {
              release = resolve;
            })
          : Promise.resolve({ durable: true, stored: batch.length });
      },
    },
  };
  const runtime = host as unknown as ReportRuntime,
    center = installUserCenter(host);
  const table: ReportTable = {
    gameId: "opaque",
    roomId: 700000,
    roomType: 987,
    agentId: 7,
    kind: "normal",
    currentInning: 1,
    members: [{ uid: 42 }],
  };
  runtime.registry.setTable(700000, table, 7, "opaque");
  table.recordUserCenter!([{ uid: 42, score: 10, xiaZhuData: 20, walletAmount: 100 }]);
  await Promise.resolve();
  const state = runtime.userCenterState!,
    records = state.records,
    outgoing = state.outgoing,
    task = state.writeTask!;
  assert.equal(batches.length, 1);
  table.currentInning = 2;
  table.recordUserCenter!([{ uid: 42, score: -5, xiaZhuData: 10, walletAmount: 95 }]);
  const recreated = installUserCenter(host),
    joined = recreated.flush();
  assert.equal(state.writeTask, task);
  assert.equal(batches.length, 1);
  assert.equal(outgoing.size, 2);
  release({ durable: false, stored: 0 });
  await Promise.all([task, joined]);
  assert.equal(errors.length, 1);
  assert.equal(outgoing.size, 1);
  assert.equal(state.roomOutgoing.size, 1);
  assert.equal([...outgoing.values()][0].inning, 2);
  await recreated.flush();
  await center.flush();
  assert.equal(batches.length, 2);
  assert.equal(batches[0][0].inning, 1);
  assert.equal(batches[1][0].inning, 2);
  assert.equal(runtime.userCenterState, state);
  assert.equal(state.records, records);
  assert.equal(state.outgoing, outgoing);
  assert.equal(records.size, 2);
  assert.equal(outgoing.size, 0);
  assert.equal(state.roomOutgoing.size, 0);
  assert.equal(roomBatches.length, 2);
});

test("ordinary settlement reports keep personal data while one room document retains the hand", () => {
  const host: GameRuntime = {
    env: "dev",
    registry: createRegistry(),
    wallet: {},
    log: { error() {} },
  };
  const runtime = host as unknown as ReportRuntime,
    center = installUserCenter(host);
  const finalReports: UserCenterReport[][] = [];
  runtime.wallet!.stageFinalReports = (_table, reports) => {
    finalReports.push([...reports]);
    return true;
  };
  const table: ReportTable = {
    gameId: "opaque",
    roomId: 700001,
    roomType: 987,
    agentId: 7,
    kind: "normal",
    currentInning: 1,
    members: [
      { uid: 42, point: 100, posName: 1 },
      { uid: 43, point: 100 },
      { uid: 90000001, bot: true, point: 100 },
    ],
  };
  runtime.registry.setTable(700001, table, 7, "opaque");
  const results = [
    { uid: 42, score: 10, xiaZhuData: 20, walletAmount: 110 },
    { uid: 43, score: -10, xiaZhuData: 20, walletAmount: 90 },
    { uid: 90000001, score: 20, xiaZhuData: 20, walletAmount: 999 },
  ];
  const original = structuredClone(results);
  table.recordUserCenter!(results);
  table.recordUserCenter!(results);
  assert.equal(runtime.userCenterState!.records.size, 2);
  const record = center.query({ userId: 42, agentId: 7 }).records[0];
  assert.equal(record.balance, 110);
  assert.ok(!JSON.stringify(record.detail).includes("walletAmount"));
  assert.ok(!JSON.stringify(record.detail).includes("999"));
  assert.deepEqual(results, original);
  assert.equal(runtime.userCenterState!.roomOutgoing.size, 1);
  const room = [...runtime.userCenterState!.roomOutgoing.values()][0];
  assert.equal(room.players.length, 3);
  assert.equal(room.players[0].posName, 1);
  assert.equal(room.players[2].isBot, true);
  assert.equal(finalReports.length, 2);
  for (const reports of finalReports) {
    assert.equal(reports.length, 2);
    for (const saved of reports) {
      assert.equal(saved.roomInstanceId, room.roomInstanceId);
      assert.equal(saved.inningId, room.inningId);
      assert.equal(saved.players, undefined);
      assert.equal(saved.room, undefined);
      assert.equal(saved.detail?.firstGameList, undefined);
      assert.equal(saved.detail?.gameEndData, undefined);
      assert.equal((saved.detail?.personalPlayer as { uid: number }).uid, saved.userId);
    }
  }
});

test("Holdem personal reports retain only the MVP, richest and biggest-loser summaries", () => {
  const host: GameRuntime = {
    env: "dev",
    registry: createRegistry(),
    wallet: {},
    log: { error() {} },
  };
  const runtime = host as unknown as ReportRuntime,
    center = installUserCenter(host),
    finalReports: UserCenterReport[][] = [];
  runtime.wallet!.stageFinalReports = (_table, reports) => {
    finalReports.push([...reports]);
    return true;
  };
  const members = [1, 2, 3, 4, 5].map((uid) => ({ uid, point: 100, name: `p${uid}` })),
    table: ReportTable = {
      gameId: "holdem",
      roomId: 700002,
      roomType: 19,
      agentId: 7,
      kind: "normal",
      currentInning: 1,
      members,
      hand: { statsPlayers: members },
      roomFeatures: {
        players: new Map(
          [
            { uid: 1, score: 20, takeIn: 100, hands: 8, wins: 4, vpip: 3 },
            { uid: 2, score: -1, takeIn: 500, hands: 9, wins: 2, vpip: 4 },
            { uid: 3, score: 30, takeIn: 200, hands: 10, wins: 8, vpip: 7 },
            { uid: 4, score: -20, takeIn: 150, hands: 7, wins: 2, vpip: 0 },
            { uid: 5, score: 10, takeIn: 900, hands: 11, wins: 5, vpip: 6 },
          ].map((row) => [
            row.uid,
            {
              uid: row.uid,
              totalPoint: row.takeIn,
              carryOutPoint: 0,
              totalHands: row.hands,
              winHands: row.wins,
              voluntaryHands: row.vpip,
              voluntaryKnownHands: row.hands,
              totalStream: 0,
              winLostScore: row.score,
              userInfo: userInfoOf({ uid: row.uid, name: `p${row.uid}`, icon: "icon" }),
            },
          ]),
        ),
        startedAt: 1,
        totalHands: 11,
        totalStream: 3000,
        totalPot: 1200,
        totalInsurance: 45,
        settledInning: 0,
      },
    };
  table.smallBlind = 10;
  table.bigBlind = 20;
  table.roomFeatures!.maxPot = 2032;
  runtime.registry.setTable(table.roomId, table, 7, "holdem");
  table.recordUserCenter!(
    [
      { uid: 1, score: 20, xiaZhuData: 100 },
      { uid: 2, score: -1, xiaZhuData: 100 },
      { uid: 3, score: 30, xiaZhuData: 100 },
      { uid: 4, score: -20, xiaZhuData: 100 },
      { uid: 5, score: 10, xiaZhuData: 100 },
    ],
    { inning: 1 },
  );

  const saved = center.query({ userId: 1, agentId: 7 }).records[0],
    room = [...runtime.userCenterState!.roomOutgoing.values()][0];
  assert.equal(saved.room?.roomResults, undefined, "personal financial report omits room history");
  assert.equal(room.room.totalInsurance, 45);
  const personal = finalReports[0][0];
  assert.ok(personal);
  assert.equal(personal.players, undefined);
  assert.equal(personal.detail?.firstGameList, undefined);
  const summary = projectUserCenter({ records: [personal] }, {
    kind: "battles", userId: 1, agentId: 7, roomType: 19, currency: "CNY",
    startTime: 0, endTime: personal.endedAt, page: 1, size: 10,
  }).infoList[0] as Record<string, unknown>;
  assert.equal(summary.smallBlind, 10);
  assert.equal(summary.bigBlind, 20);
  assert.equal(summary.maxBottomPool, 2032);
  assert.equal(summary.totalTakeIn, 1850);
  assert.equal(summary.totalInsurance, 45);
  assert.deepEqual(summary.roomResults, room.room.roomResults);
  assert.doesNotMatch(JSON.stringify(personal.detail?.roomSummary), /handPais|showCards|wallet|balance|firstGameList/);
  assert.equal(table.roomFeatures.players.size, 5, "complete room aggregates remain in memory");
  const storedHighlights = room.room.roomResults as {
    uid: number;
    score: number;
    takeIn: number;
    winRate: number;
    joinPercent: number;
    tableJoinPercent: number;
    manualBetNum: number;
    walksNum: number;
  }[];
  assert.deepEqual(
    storedHighlights.map((row) => row.uid),
    [3, 5, 4],
  );
  assert.deepEqual(
    storedHighlights.map((row) => [row.score, row.takeIn, row.winRate]),
    [
      [30, 200, 80],
      [10, 900, 45],
      [-20, 150, 29],
    ],
  );
  assert.deepEqual(
    storedHighlights.map((row) => [row.joinPercent, row.tableJoinPercent]),
    [
      [70, 70],
      [54.55, 54.55],
      [0, 0],
    ],
  );
  assert.deepEqual(
    storedHighlights.map((row) => [row.manualBetNum, row.walksNum]),
    [
      [7, 0],
      [6, 0],
      [0, 0],
    ],
  );
  assert.equal(storedHighlights.length, 3);
  assert.equal(saved.room?.totalTakeIn, 1850);
  assert.equal(
    room.players.length,
    5,
    "the single room-history document keeps replay participants",
  );
});
