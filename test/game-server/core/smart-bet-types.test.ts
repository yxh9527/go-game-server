import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSmartBet } from "../../../game-server/src/core/smart-bet.ts";
import type {
  SmartRuntime,
  SmartTable,
  SmartGame,
  SmartRequest,
  SmartTask,
  SmartProjection,
  SmartRpcResults,
  SmartGateway,
} from "../../../game-server/src/core/smart-bet-types.ts";
import type { GameRuntime, RoomState } from "../../../shared/types.ts";
import { createRegistry } from "../../../game-server/src/registry.ts";
import { historyFixture } from "../../fixtures/hot-history.mts";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};
function fixture(prod = false) {
  const registry = createRegistry(),
    table: SmartTable = {
      roomId: 58010000,
      roomType: 58,
      inning: 1,
      state: 2,
      playerBets: new Map(),
    },
    errors: unknown[][] = [],
    calls: { action: string; input: unknown }[] = [];
  let bets = 0,
    records = 0;
  table.recordUserCenter = () => {
    records++;
  };
  registry.setTable(table.roomId, table as RoomState, 7, "baccarat");
  registry.bind(
    {},
    {
      userId: 42,
      agentId: 7,
      authenticated: true,
      inRoom: true,
      hundredRoomIds: new Set([table.roomId]),
    },
  );
  const gateway: SmartGateway = {
    async smartTask<A extends keyof SmartRpcResults>(
      action: A,
      input: unknown,
    ): Promise<SmartRpcResults[A]> {
      calls.push({ action, input });
      return (
        action === "list"
          ? []
          : { stored: true, task: structuredClone((input as { task: SmartTask }).task) }
      ) as SmartRpcResults[A];
    },
  };
  const runtime: GameRuntime = {
    env: prod ? "prod" : "dev",
    registry,
    gateway,
    log: { error: (...values: unknown[]) => errors.push(values) },
    wallet: {
      lotteryFor: () => ({
        identity: () => ({ roundId: "original-round", agent: 7, gameId: 92058, level: 1 }),
      }),
    },
  };
  const game: SmartGame = {
    id: "baccarat",
    betState: () => 2,
    betOptions: () => ({ minBet: 1, maxBet: 1000, areas: [{ areaId: 1 }] }),
    placeBet(ctx) {
      bets++;
      ctx.send(0, { code: 0 });
      return true;
    },
  };
  const user = { agentId: 7, userId: 42, currency: "CNY" },
    request: SmartRequest = {
      action: "create",
      roomType: 58,
      roomId: table.roomId,
      strategy: "FIXED",
      areaId: 1,
      betAmount: 100,
      stopCountLimit: 2,
      requestId: "original",
    };
  const smart = createSmartBet(
    runtime,
    () => game,
    () => ({}),
  );
  return {
    runtime,
    table,
    registry,
    game,
    user,
    request,
    smart,
    gateway,
    calls,
    errors,
    state: () => (runtime as unknown as SmartRuntime).smartBetState!,
    get bets() {
      return bets;
    },
    get records() {
      return records;
    },
  };
}

test("smart task contracts retain unknown request inputs and concrete task counts without claiming storage JSON is validated", async () => {
  const f = fixture(),
    created = await f.smart.command(f.user, f.request);
  assert.ok(created.taskId);
  assert.ok(created.taskDetail);
  const task: SmartProjection = created.taskDetail,
    count: number = task.completedCount;
  assert.equal(count, 0);
  assert.equal(task.executionLocal, true);
  assert.equal(f.bets, 0);
  assert.equal((await f.smart.command(f.user, { ...f.request })).taskId, created.taskId);
  assert.equal(f.state().tasks.size, 1);
  const verify = async () => {
    // @ts-expect-error Wire amounts remain unknown before the original numeric checks.
    const amount: number = f.request.betAmount;
    // @ts-expect-error Task versions are numeric durable progress values.
    f.state().tasks.get(created.taskId!)!.version = "2";
    const list = await f.gateway.smartTask("list", {});
    // @ts-expect-error An RPC list is not interpreted before its original array check.
    const tasks: SmartTask[] = list;
    void amount;
    void tasks;
  };
  void verify;
});

test("failed smart task inputs are rejected before persistent writes, real wagers or resident task creation", async () => {
  const f = fixture(true);
  for (const patch of [
    { roomType: 19 },
    { strategy: "GOOD_ROAD" },
    { betAmount: 0 },
    { stopCountLimit: 1001 },
    { areaId: 0 },
    { requestId: "invalid spaces" },
    { takeProfit: -1 },
  ])
    await assert.rejects(f.smart.command(f.user, { ...f.request, ...patch }));
  assert.equal(f.calls.length, 0);
  assert.equal(f.bets, 0);
  assert.equal(f.state().tasks.size, 0);
  assert.equal(f.state().pending.size, 0);
  const valid = await f.smart.command(f.user, f.request);
  assert.ok(valid.taskId);
  assert.deepEqual(
    f.calls.map((call) => call.action),
    ["list", "save"],
  );
  assert.equal(f.bets, 0);
  await assert.rejects(f.smart.command(f.user, { ...f.request, betAmount: 200 }), { status: 409 });
  assert.equal(f.calls.length, 2);
  assert.equal(f.state().tasks.size, 1);
});

test("real smart controller replacement shares an in-flight save and a stale acknowledgement cannot erase the newer queued snapshot", async () => {
  const f = fixture(true),
    created = await f.smart.command(f.user, f.request),
    task = f.state().tasks.get(created.taskId!)!,
    gate = deferred(),
    hot = historyFixture([
      fileURLToPath(new URL("../../../game-server/src/core/smart-bet.ts", import.meta.url)),
    ]);
  Object.assign(task, { status: "stopped", stopping: true, version: 2 });
  const original = structuredClone(task);
  f.state().pending.set(task.taskId, original);
  let saves = 0;
  f.gateway.smartTask = async <A extends keyof SmartRpcResults>(action: A, input: unknown) => {
    assert.equal(action, "save");
    saves++;
    await gate.promise;
    return {
      stored: true,
      task: structuredClone((input as { task: SmartTask }).task),
    } as SmartRpcResults[A];
  };
  try {
    hot.write(0);
    const old: typeof import("../../../game-server/src/core/smart-bet.ts") = await hot.load(0, 0),
      first = old.createSmartBet(
        f.runtime,
        () => f.game,
        () => ({}),
      ),
      pending = first.flush(),
      owner = f.state(),
      write = owner.writeTask;
    assert.ok(write);
    assert.equal(saves, 1);
    task.version = 3;
    task.activeAttempt = {
      roundId: "unresolved",
      agent: 7,
      gameId: 92058,
      level: 1,
      inning: 1,
      attemptId: "attempt",
      areaId: 1,
    };
    const newer = structuredClone(task);
    owner.pending.set(task.taskId, newer);
    hot.write(1);
    const next: typeof import("../../../game-server/src/core/smart-bet.ts") = await hot.load(0, 1),
      second = next.createSmartBet(
        f.runtime,
        () => f.game,
        () => ({}),
      ),
      joined = second.flush();
    assert.equal(f.state(), owner);
    assert.equal(owner.writeTask, write);
    assert.equal(saves, 1);
    gate.resolve();
    await Promise.all([pending, joined]);
    assert.equal(owner.tasks.get(task.taskId), task);
    assert.equal(owner.pending.get(task.taskId), newer);
    assert.equal(owner.retired!.size, 0);
    assert.equal(owner.writeTask, null);
    assert.equal(f.table.smartTasks!.get(task.taskId), task);
    assert.equal(saves, 1);
    assert.equal(f.bets, 0);
  } finally {
    gate.resolve();
    hot.close();
  }
});

test("task stop after one accepted wager waits for its settlement and replacement hooks count the original result once", async () => {
  const f = fixture(),
    created = await f.smart.command(f.user, f.request),
    task = f.state().tasks.get(created.taskId!)!,
    hot = historyFixture([
      fileURLToPath(new URL("../../../game-server/src/core/smart-bet.ts", import.meta.url)),
    ]);
  await f.smart.tick(f.table as RoomState);
  await f.smart.flush();
  assert.equal(f.bets, 1);
  assert.equal(task.pendingInning, 1);
  try {
    hot.write(0);
    const module: typeof import("../../../game-server/src/core/smart-bet.ts") = await hot.load(
        0,
        0,
      ),
      next = module.createSmartBet(
        f.runtime,
        () => f.game,
        () => ({}),
      );
    await next.command(f.user, { action: "stop", roomType: 58, taskId: created.taskId });
    assert.equal(task.stopping, true);
    assert.equal(task.status, "running");
    await next.tick(f.table as RoomState);
    assert.equal(f.bets, 1);
    f.table.recordUserCenter!([{ uid: 42, score: -100 }], { inning: 1 });
    await next.flush();
    assert.equal(task.profit, -100);
    assert.equal(task.totalBetAmount, 100);
    assert.equal(task.completedCount, 1);
    assert.equal(task.loseCount, 1);
    assert.equal(task.status, "stopped");
    assert.equal(task.pendingInning, undefined);
    f.table.recordUserCenter!([{ uid: 42, score: -100 }], { inning: 1 });
    await next.flush();
    assert.equal(task.completedCount, 1);
    assert.equal(f.records, 2);
    f.table.inning = 2;
    await next.tick(f.table as RoomState);
    assert.equal(f.bets, 1);
    assert.equal(f.state().tasks.get(task.taskId), task);
  } finally {
    hot.close();
  }
});
