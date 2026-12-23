import assert from "node:assert/strict";
import test from "node:test";
import { createRegistry } from "../../../game-server/src/registry";
import { installUserCenter } from "../../../game-server/src/core/history/user-center";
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
      { uid: 42, point: 100 },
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
