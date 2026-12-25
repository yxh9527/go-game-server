import test from "node:test";
import assert from "node:assert/strict";
import { distributedGames } from "../fixtures/distributed-games";
import { logGameServerFault } from "../../shared/game-server-routing";
import { createTournamentTables } from "../../match/src/tables";
import { requestControl } from "../../shared/tournament-control";
import { createDistributedTournamentTables } from "../../match/src/distributed-tables";
import type { DistributedTournamentOptions } from "../../match/src/types";

test("each checkpoint requires identical next-hand rules and retries a lost commit without reselecting", async (t) => {
  const f = await distributedGames(t);
  if (!f) return;
  const starts: { node: string; release?: string }[] = [];
  const available = new Map(f.nodes.map((n) => [n.address, n.id === "node-0" ? "v2" : "base"]));
  let conflict = true, lost = true, lostCommit = true;
  const commits: string[] = [];
  const request: DistributedTournamentOptions["requestControl"] = async <T>(address: string, _secret: string, raw: unknown) => {
    const command = raw as { action: string; gameRelease?: string; checkpoint: { gameRelease: string } };
    const node = f.nodes.find((n) => n.address === address)!;
    if (command.action === "distributed-start") {
      starts.push({ node: node.id, release: command.gameRelease });
      if (node.id === "node-2" && lost) { lost = false; throw Error("lost start acknowledgement"); }
      const gameRelease = conflict && node.id === "node-1" ? "base" : command.gameRelease ?? available.get(address);
      return { processId: node.id, gameRelease } as T;
    }
    if (command.action === "distributed-prepare") return { processId: node.id, gameRelease: available.get(address) } as T;
    if (command.action === "distributed-commit") {
      commits.push(command.checkpoint.gameRelease);
      if (lostCommit) { lostCommit = false; throw Error("lost commit acknowledgement"); }
    }
    return { processId: node.id, checkpointReady: true, players: f.players(14)
      .filter((_, i) => i % 2 === node.slot).map((p) => ({ uid: p.userId, point: p.points })) } as T;
  };
  const coordinator = createDistributedTournamentTables({ ...f.runtime, config: f.runtime.config! }, {
    requestControl: request, blindPlan: async () => [{ type: 1, min: 5, max: 10, interval: 0, bet: 0 }],
  });
  await assert.rejects(coordinator.start(f.row, f.players(14)), { reason: "MATCH_INTEGRITY_FAILURE" });
  assert.equal(JSON.parse((await f.redis.get("gogame:tournament-plan:v2:17:900"))!).gameRelease, "v2");
  conflict = false;
  available.set(f.nodes[0].address, "base");
  await coordinator.start(f.row, f.players(14));
  assert.deepEqual(starts, [
    { node: "node-0", release: undefined }, { node: "node-1", release: "v2" },
    { node: "node-0", release: "v2" }, { node: "node-1", release: "v2" },
  ]);
  await coordinator.release(f.row);
  await f.add();
  await f.directory.drain("node-1", true);
  const checkpoint = { revision: 0, admissions: [] };
  await assert.rejects(coordinator.advance(f.row, checkpoint), /lost start acknowledgement/);
  available.set(f.nodes[2].address, "v3");
  await assert.rejects(coordinator.advance(f.row, checkpoint), /玩法版本尚未一致/);
  assert.deepEqual(commits, []);
  available.set(f.nodes[0].address, "v3");
  await assert.rejects(coordinator.advance(f.row, checkpoint), /lost commit acknowledgement/);
  available.set(f.nodes[0].address, "v4");
  available.set(f.nodes[2].address, "v4");
  const next = await coordinator.advance(f.row, checkpoint);
  assert.deepEqual(commits, ["v3", "v3", "v3", "v3"]);
  assert.equal(JSON.parse((await f.redis.get("gogame:tournament-plan:v2:17:900"))!).gameRelease, "v3");
  assert.deepEqual(next.tables.map((table) => table.gameServerId), ["node-0", "node-2"]);
  assert.deepEqual(starts.slice(-2), [{ node: "node-2", release: undefined }, { node: "node-2", release: undefined }]);
});

test("real Redis and signed WS controls split one tournament across instances and migrate only after a committed checkpoint", async (t) => {
  const f = await distributedGames(t);
  if (!f) return;
  const initial = await f.coordinator.start(f.row, f.players(14));
  assert.equal(initial.gameServerId, "distributed");
  assert.equal(initial.length, 2);
  assert.deepEqual(
    initial.map((table) => table.gameServerId),
    ["node-0", "node-1"],
  );
  assert.ok(
    f.tables().every((table) => table.mtt.paused),
    "SQL start has not committed/released yet",
  );
  await f.coordinator.release(f.row);
  f.settle();
  const peer = await f.join(1, 10002, initial[1].room_id);
  assert.equal((await f.coordinator.status(f.row)).ready, true);
  const third = await f.add();
  assert.equal(f.runtime.config.game_servers.length, 2, "coordinator retains old seed list");
  await f.directory.drain("node-1", true);
  await f.games[1].lease.renew({ ready: true });
  f.games[1].runtime.gameServerDraining = f.games[1].lease.draining;
  // Simulate a slow in-flight hand. No chips or table ownership may change.
  const slow = f.games[1].runtime.registry.getTable(initial[1].room_id, 17, "holdem");
  slow.hand = { sentinel: true };
  slow.phase = "playing";
  assert.equal((await f.coordinator.status(f.row)).ready, false);
  await assert.rejects(
    f.coordinator.advance(f.row, { revision: 0, admissions: [] }),
    (error: any) => error.status === 409,
  );
  assert.equal(slow.members.length, 7);
  assert.equal(third.runtime.registry.tables.size, 0);
  f.settle();
  const next = await f.coordinator.advance(f.row, { revision: 0, admissions: [] });
  assert.deepEqual(
    next.tables.map((table) => table.gameServerId),
    ["node-0", "node-2"],
  );
  assert.equal(
    next.players.reduce((sum, player) => sum + player.point, 0),
    1400,
  );
  assert.equal(
    f.games[1].runtime.registry.tables.size,
    1,
    "old tables retained until match authority commits",
  );
  assert.ok(f.tables().every((table) => table.mtt.paused));
  const retried = await f.coordinator.advance(f.row, { revision: 0, admissions: [] });
  assert.deepEqual(retried.players, next.players, "lost acknowledgment cannot apply chips twice");
  await f.coordinator.release(f.row);
  assert.equal(f.games[1].runtime.registry.tables.size, 0);
  assert.equal(f.games[1].runtime.tournamentRooms.matches.size, 0);
  await new Promise<any>((resolve: (value?: any) => void) => setImmediate(resolve));
  assert.ok(
    peer.messages.some(
      (frame) => frame.msgid === 20004 && frame.payload.roomId === next.tables[1].room_id,
    ),
  );
  await f.join(2, 10002, next.tables[1].room_id);
  const coordinator = await createTournamentTables(f.runtime);
  f.settle();
  assert.equal((await coordinator.status(f.row)).revision, 1);
  await assert.rejects(
    requestControl(f.nodes[0].address, f.config.match_control_secret, {
      agentId: 17,
      matchId: f.row.id,
      action: "distributed-clock",
      controlVersion: 1,
      clock: { pauseRequested: true },
      pauseVersion: 99,
    }),
    (error: any) => error.status === 409,
  );
  const invalidated = await coordinator.invalidate(f.row);
  assert.equal(invalidated.released, true);
  assert.equal(f.tables().length, 0);
  assert.deepEqual(f.errors, []);
});

test("global pause waits for every hand and animation, freezes signup clock, then resumes once", async (t) => {
  const f = await distributedGames(t);
  if (!f) return;
  await f.coordinator.start(f.row, f.players(10));
  await f.coordinator.release(f.row);
  const tables = f.tables();
  tables[0].hand = {};
  tables[0].phase = "playing";
  const requested = await f.coordinator.pause(f.row, { paused: true, pauseVersion: 1 });
  assert.equal(requested.clock.pauseRequested, true);
  assert.equal(requested.clock.pauseAt, null);
  f.settle();
  tables[1].startAt = f.now() + 3000;
  assert.equal((await f.coordinator.status(f.row)).clock.pauseAt, null);
  f.advanceTime(3000);
  const paused = await f.coordinator.status(f.row);
  assert.equal(paused.clock.pauseAt, f.now());
  f.advanceTime(90000);
  assert.equal((await f.coordinator.status(f.row)).clock.pauseAt, paused.clock.pauseAt);
  const resumed = await f.coordinator.pause(f.row, { paused: false, pauseVersion: 2 });
  assert.equal(resumed.clock.registrationDelayMs, 90000);
  assert.equal(resumed.clock.pauseRequested, false);
  assert.equal(
    (await f.coordinator.pause(f.row, { paused: false, pauseVersion: 2 })).clock
      .registrationDelayMs,
    90000,
  );
});

test("automatic pause and timed rest use a global hand boundary across both nodes", async (t) => {
  for (const type of [2, 3])
    await t.test("blind item type " + type, async (t) => {
      const f = await distributedGames(t);
      if (!f) return;
      await f.coordinator.start(f.row, f.players(10), [
        { type: 1, min: 5, max: 10, interval: 60 },
        { type, interval: type === 3 ? 30 : 0 },
        { type: 1, min: 10, max: 20, interval: 0 },
      ]);
      await f.coordinator.release(f.row);
      f.settle();
      const tables = f.tables();
      tables[1].hand = {};
      tables[1].phase = "playing";
      f.advanceTime(61000);
      const waiting = await f.coordinator.status(f.row);
      assert.equal(waiting.ready, false);
      if (type === 2) assert.equal(waiting.clock.pauseAt, null);
      else assert.equal(waiting.clock.restUntil, 0);
      f.settle();
      const boundary = await f.coordinator.status(f.row);
      if (type === 2) {
        assert.equal(boundary.clock.pauseAt, f.now());
        f.advanceTime(30000);
        const resumed = await f.coordinator.pause(f.row, { paused: false, pauseVersion: 2 });
        assert.equal(resumed.clock.bigBlind, 20);
        assert.equal(resumed.clock.completedPauseIndex, 1);
      } else {
        assert.equal(boundary.clock.restUntil, f.now() + 30000);
        f.advanceTime(30000);
        const resumed = await f.coordinator.status(f.row);
        assert.equal(resumed.clock.restUntil, 0);
        assert.equal(resumed.clock.bigBlind, 20);
      }
    });
});

test("a faulted tournament hand cannot advance or be reconstructed", async (t) => {
  const f = await distributedGames(t);
  if (!f) return;
  await f.coordinator.start(f.row, f.players(10));
  await f.coordinator.release(f.row);
  f.settle();
  logGameServerFault(f.games[1].runtime, new Error("engine failure"), { table: f.tables()[1] });
  const failed = f.tables()[1];
  failed.mtt.paused = false;
  failed.startAt = 0;
  await f.games[1].tick();
  assert.equal(
    failed.hand,
    null,
    "faulted competition cannot deal another hand while match persists the void decision",
  );
  await assert.rejects(
    f.coordinator.status(f.row),
    (error: any) => error.reason === "MATCH_STATE_LOST",
  );
  assert.equal((await f.coordinator.invalidate(f.row)).released, true);
  assert.equal(f.tables().length, 0);
});

test("late signup/reentry adds points once, merges final tables and releases terminal plan after one hour", async (t) => {
  const f = await distributedGames(t);
  if (!f) return;
  (f.row as any).rebuy_time = 1;
  await f.coordinator.start(f.row, f.players(10));
  await f.coordinator.release(f.row);
  f.settle();
  const survivor = f.tables()[0].members[0];
  for (const table of f.tables()) for (const player of table.members) player.point = 0;
  survivor.point = 1000;
  let next = await f.coordinator.advance(f.row, { revision: 0, admissions: [] });
  assert.equal(next.waitingForReentry, true);
  assert.equal(next.finished, false);
  assert.equal(next.tables.length, 1);
  await f.coordinator.release(f.row);
  f.settle();
  const admissions = [
    { uid: 10002, point: 100, reentry: true, reentryNumber: 1, key: "reentry-original" },
    { uid: 20001, point: 100, key: "late-original" },
  ];
  next = await f.coordinator.advance(f.row, { revision: 1, admissions });
  assert.equal(next.players.length, 3);
  assert.equal(
    next.players.reduce((sum, player) => sum + player.point, 0),
    1200,
  );
  const retry = await f.coordinator.advance(f.row, { revision: 1, admissions });
  assert.equal(
    retry.players.reduce((sum, player) => sum + player.point, 0),
    1200,
  );
  await f.coordinator.release(f.row);
  f.settle();
  assert.equal((await f.coordinator.status(f.row)).players.length, 3);
  const table = f.tables()[0];
  for (const player of table.members) player.point = player.uid === survivor.uid ? 1200 : 0;
  f.advanceTime(301000);
  next = await f.coordinator.advance(f.row, { revision: 2, admissions: [] });
  assert.equal(next.finished, true);
  await f.coordinator.release(f.row);
  const results = [...f.players(10).map((player) => player.userId), 20001].map((uid, index) => ({
    uid,
    rank: index + 1,
    award: 0,
    ticketNum: 0,
  }));
  assert.equal((await f.coordinator.awards(f.row, results)).acknowledged, true);
  for (const game of f.games) game.runtime.config.tournament_cleanup_delay_ms = 0;
  await f.coordinator.invalidate({ ...f.row, id: 999 });
  await f.coordinator.cleanup(f.row);
  f.advanceTime(60001);
  assert.equal((await f.coordinator.cleanup(f.row)).released, true);
  const ttl = await f.redis.pttl("gogame:tournament-plan:v2:17:900");
  assert.ok(ttl > 3500000 && ttl <= 3600000);
  await f.coordinator.cleanup(f.row);
  assert.ok(
    (await f.redis.pttl("gogame:tournament-plan:v2:17:900")) <= ttl,
    "repeated terminal cleanup never renews retention",
  );
});
