import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { RoomState } from "../../shared/types";
import { signControl } from "../../shared/tournament-control";
import { createGameReleases } from "../../game-server/src/game-release";
import { createTournamentControl } from "../../game-server/src/core/tournament/control";
import { loadGames } from "../../game-server/src/games/catalog";
import type { CatalogEntry, GameCatalog } from "../../game-server/src/games/catalog-types";
import { tournamentRuntime } from "../fixtures/tournament-runtime";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "gogame-tournament-release-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const x = tournamentRuntime();
  t.after(x.close);
  const base = await loadGames();
  const holdem = base.byRoomType.get(101)!;
  const updated = Object.create(holdem, {
    config: { value: { ...holdem.config, betTime: 73 } },
    buildConf: { value(table: RoomState) { return { ...holdem.buildConf(table), gameName: "Championship" }; } },
  }) as CatalogEntry;
  const candidate: GameCatalog = { list: base.list.map(game => game === holdem ? updated : game), byRoomType: new Map(base.byRoomType) };
  for (const type of updated.roomTypes) candidate.byRoomType.set(type, updated);
  const releases = createGameReleases(base, {
    directory,
    load: async dir => {
      if (path.basename(dir) !== "v2") throw new Error("release not installed");
      return { loadGames: async () => candidate };
    },
    log: { info() {}, warn() {} },
  });
  const control = await createTournamentControl(x.runtime, releases.tournamentGame, x.io);
  const start = x.start();
  async function call(matchId: number, action: string, body: object = {}) {
    let reply!: { code: number; error?: string; data: { gameRelease: string; tables: { room_id: number }[] } };
    await control.handle({ readyState: 1, send(raw) { reply = JSON.parse(raw); } }, signControl(x.secret, {
      agentId: start.agentId, matchId, action, controlVersion: 1, ...body,
    }));
    return reply;
  }
  function desk(roomId: number) {
    const table = x.runtime.registry!.getTable(roomId, start.agentId, holdem.id);
    assert.ok(table);
    return table;
  }
  function assertDesk(roomId: number, released: boolean) {
    const table = desk(roomId);
    const dispatch = releases.atBoundary(table, Number.MAX_SAFE_INTEGER)!;
    const conf = dispatch.buildConf(table);
    assert.equal(conf.betTime, released ? 73 : holdem.config.betTime, "table factory kept the tournament's timer");
    assert.equal(conf.gameName === "Championship", released, "client config used the tournament's handler");
    assert.equal(releases.pending(table), false);
  }
  return { call, desk, assertDesk, start, select: (id: string) => writeFile(path.join(directory, "active"), id) };
}

test("publication and rollback affect new competitions, not desks allocated later for an existing roster", async t => {
  const f = await fixture(t);
  const players = Array.from({ length: 7 }, (_, i) => ({ uid: i + 1, point: 100 }));
  const request = { config: f.start.config, players };
  const first = await f.call(10, "start", request);
  assert.equal(first.code, 200, first.error);
  assert.equal(first.data.gameRelease, "base");
  await f.select("v2");
  const next = await f.call(11, "start", request);
  assert.equal(next.code, 200, next.error);
  assert.equal(next.data.gameRelease, "v2");
  f.assertDesk(first.data.tables[0].room_id, false);
  f.assertDesk(next.data.tables[0].room_id, true);
  await f.select("base");
  const rollback = await f.call(12, "start", request);
  assert.equal(rollback.code, 200, rollback.error);
  f.assertDesk(rollback.data.tables[0].room_id, false);
  const desk = f.desk(next.data.tables[0].room_id);
  Object.assign(desk, { phase: "idle", startAt: 0 });
  desk.mtt.paused = true;
  const expanded = await f.call(11, "advance", { revision: 0, admissions: [{ uid: 8, point: 100, key: "match:7:11:8:1" }] });
  assert.equal(expanded.code, 200, expanded.error);
  assert.equal(expanded.data.tables.length, 2);
  for (const { room_id } of expanded.data.tables) {
    assert.equal(f.desk(room_id).members.length, 4, "rebalance moved players into the new desk");
    f.assertDesk(room_id, true);
  }
});

test("a cold node loads the signed original release for an empty shell and rejects missing or conflicting pins", async t => {
  const f = await fixture(t);
  await f.select("base");
  const { players, config } = f.start;
  const roster = players.map(p => p.uid);
  const shell = { config: { ...config, distributed: true }, roster, tables: [] };
  assert.equal((await f.call(99, "distributed-start", shell)).code, 409);
  assert.equal((await f.call(99, "distributed-start", { ...shell, gameRelease: "missing" })).code, 503);
  const started = await f.call(99, "distributed-start", { ...shell, gameRelease: "v2" });
  assert.equal(started.code, 200, started.error);
  assert.equal(started.data.gameRelease, "v2");
  assert.deepEqual(started.data.tables, []);
  assert.equal((await f.call(99, "distributed-start", { ...shell, gameRelease: "base" })).code, 409);
  const tables = [{ gameServerId: "game-server-1", room_id: 81000100, room_index: 1, players }];
  const checkpoint = { digest: "moving-in", version: 1, roster, tables };
  for (const action of ["distributed-prepare", "distributed-commit", "distributed-release"]) {
    const reply = await f.call(99, action, { checkpoint });
    assert.equal(reply.code, 200, reply.error);
  }
  f.assertDesk(tables[0].room_id, true);
  const fresh = await f.call(100, "start", { config, players });
  assert.equal(fresh.code, 200, fresh.error);
  f.assertDesk(fresh.data.tables[0].room_id, false);
});
