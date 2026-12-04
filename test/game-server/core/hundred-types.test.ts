import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fixtureGameContext } from "../../fixtures/game-context.ts";
import { historyFixture } from "../../fixtures/hot-history.mts";

function fixture() {
  return historyFixture([
    fileURLToPath(new URL("../../../game-server/src/core/HundredGame.ts", import.meta.url)),
  ]);
}

test("typed hundred schedulers share the original phase task across replacement and publish only after it completes", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = fixture();
  let release!: () => void,
    cycles = 0,
    robots = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const states: number[] = [];
  try {
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/HundredGame.ts");
    const game = new old.HundredGame({
      id: "demo",
      kind: "hundred",
      roomTypes: [58],
      timedPhases: [
        { state: 2, cycle: 0, seconds: 1 },
        { state: 4, cycle: 4, seconds: 6 },
      ],
    });
    const table = game.createTable(700000, 58, {}),
      bets = table.playerBets;
    const ctx = fixtureGameContext({
      table,
      io: { broadcast() {} },
      runtime: { registry: { getTable: () => table } },
    });
    game.pushState = () => {
      states.push(Number(table.state));
    };
    game.tickRobots = () => {
      robots++;
    };
    game.onCycle = async (_ctx, cycle) => {
      cycles++;
      assert.equal(cycle, 4);
      await gate;
      table.state = 4;
    };
    game.tick(ctx);
    assert.deepEqual(states, [2]);
    now += 1000;
    const task = game.tick(ctx);
    assert.ok(task);
    assert.equal(table.hundredCycleTask, task);
    assert.equal(cycles, 1);
    runtime.write(1);
    const next = (await runtime.load(0, 1)) as typeof old;
    const replacement = new next.HundredGame(game.config);
    replacement.onCycle = () => assert.fail("pending phase restarted");
    replacement.pushState = () => assert.fail("pending phase broadcast early");
    assert.equal(replacement.tick(ctx), task);
    assert.equal(table.playerBets, bets);
    assert.deepEqual(states, [2]);
    assert.equal(table.hundredPhaseIndex, 0);
    release();
    await task;
    assert.deepEqual(states, [2, 4]);
    assert.equal(table.hundredPhaseIndex, 1);
    assert.equal(table.phaseEndsAt, now + 6000);
    assert.equal(table.hundredCycleTask, null);
    assert.equal(cycles, 1);
    assert.equal(robots, 2);
  } finally {
    release();
    runtime.close();
  }
});

test("typed hundred preparation retains its task and does not advance a room removed from the original registry while waiting", async () => {
  const runtime = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    runtime.write(0);
    const module = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/HundredGame.ts");
    const game = new module.HundredGame({ id: "demo", kind: "hundred", roomTypes: [58] });
    const table = game.createTable(700000, 58, {});
    let current: unknown = table;
    const ctx = fixtureGameContext({
      table,
      io: { broadcast() {} },
      runtime: { registry: { getTable: () => current } },
    });
    game.beforeTick = () => gate;
    game.advanceCycle = () => assert.fail("retired registry entry advanced");
    const task = game.tick(ctx);
    assert.ok(task);
    assert.equal(game.tick(ctx), task);
    assert.equal(table.hundredCycleTask, task);
    current = null;
    release();
    await task;
    assert.equal(table.hundredCycleTask, null);
    assert.equal(table.tick, 0);
  } finally {
    release();
    runtime.close();
  }
});
