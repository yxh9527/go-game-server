import assert from "node:assert/strict";
import { hotSource } from "../fixtures/hot-source";
import test, { type TestContext } from "node:test";
import type { RoomState } from "../../shared/types";
import { signControl } from "../../shared/tournament-control";
import { createGameReleases } from "../../game-server/src/game-release";
import { createTournamentControl } from "../../game-server/src/core/tournament/control";
import { loadGames } from "../../game-server/src/games/catalog";
import type { CatalogEntry, GameCatalog } from "../../game-server/src/games/catalog-types";
import { tournamentRuntime } from "../fixtures/tournament-runtime";

async function fixture(t: TestContext) {
  const x = tournamentRuntime();
  t.after(x.close);
  const base = loadGames();
  const holdem = base.byRoomType.get(101)!;
  const updated = Object.create(holdem, {
    config: { value: { ...holdem.config, betTime: 73 } },
    buildConf: { value(table: RoomState) { return { ...holdem.buildConf(table), gameName: "Championship" }; } },
  }) as CatalogEntry;
  const candidate: GameCatalog = { list: base.list.map(game => game === holdem ? updated : game), byRoomType: new Map(base.byRoomType) };
  for (const type of updated.roomTypes) candidate.byRoomType.set(type, updated);
  const { source, publish: select } = hotSource(async id => {
    if (id !== "v2") throw new Error("release not installed");
    return { loadGames: () => candidate };
  });
  const releases = createGameReleases(base, {
    source,
    log: { info() {}, warn() {} },
  });
  const control = await createTournamentControl(x.runtime, releases.tournamentGame, x.io);
  const start = x.start();
  async function call(matchId: number, action: string, body: object = {}) {
    let reply!: { code: number; error?: string; data: { tables: { room_id: number }[] } };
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
    assert.equal(conf.betTime, released ? 73 : holdem.config.betTime, "桌面倒计时跟随当前手牌");
    assert.equal(table.config, dispatch.config, "配置和玩法同时切换");
    assert.equal(conf.gameName === "Championship", released, "client config used the tournament's handler");
    assert.equal(releases.pending(table), false);
  }
  return { call, desk, assertDesk, start, select, advanceTime: x.advance };
}

test("a tournament binds the latest rules only after every hand settles, including split desks and retries", async t => {
  const f = await fixture(t);
  const players = Array.from({ length: 7 }, (_, i) => ({ uid: i + 1, point: 100 }));
  const request = { config: f.start.config, players };
  const first = await f.call(10, "start", request);
  assert.equal(first.code, 200, first.error);
  await f.select("v2");
  const next = await f.call(11, "start", request);
  assert.equal(next.code, 200, next.error);
  f.assertDesk(first.data.tables[0].room_id, false);
  f.assertDesk(next.data.tables[0].room_id, true);
  const desk = f.desk(first.data.tables[0].room_id);
  const requestNext = { revision: 0, admissions: [{ uid: 8, point: 100, key: "match:7:10:8:1" }] };
  Object.assign(desk, { phase: "playing", hand: { pot: 20 }, startAt: 0 });
  assert.equal((await f.call(10, "advance", requestNext)).code, 409);
  f.assertDesk(desk.roomId, false);
  Object.assign(desk, { phase: "idle", hand: null });
  desk.mtt.paused = true;
  const expanded = await f.call(10, "advance", requestNext);
  assert.equal(expanded.code, 200, expanded.error);
  assert.equal(expanded.data.tables.length, 2);
  for (const { room_id } of expanded.data.tables) {
    assert.equal(f.desk(room_id).members.length, 4, "rebalance moved players into the new desk");
    f.assertDesk(room_id, true);
  }
  await f.select("base");
  assert.equal((await f.call(10, "advance", requestNext)).code, 200);
  const other = f.desk(expanded.data.tables[1].room_id);
  desk.mtt.paused = true;
  f.advanceTime(6000);
  Object.assign(other, { phase: "playing", hand: { pot: 10 } });
  assert.equal((await f.call(10, "advance", { revision: 1 })).code, 409);
  f.assertDesk(desk.roomId, true);
  f.assertDesk(other.roomId, true);
  Object.assign(other, { phase: "idle", hand: null });
  other.mtt.paused = true;
  const rolled = await f.call(10, "advance", { revision: 1 });
  assert.equal(rolled.code, 200, rolled.error);
  for (const { room_id } of rolled.data.tables) f.assertDesk(room_id, false);
});

test("distributed nodes may start on different local rules and update independently at settlement", async t => {
  const a = await fixture(t), b = await fixture(t);
  await a.select("v2");
  const { config, players } = a.start;
  const roster = players.map(p => p.uid);
  const tables = [{ gameServerId: "game-server-1", room_id: 81000100, room_index: 1, players }];
  const body = { config: { ...config, distributed: true }, roster, tables };
  const room = tables[0].room_id;
  for (const node of [a, b]) {
    const started = await node.call(99, "distributed-start", body);
    assert.equal(started.code, 200, started.error);
    assert.equal((await node.call(99, "distributed-initial-release")).code, 200);
  }
  await b.select("v2");
  a.assertDesk(room, true);
  b.assertDesk(room, false);
  const checkpoint = { version: 1, digest: "settled", roster, tables };
  for (const node of [a, b]) {
    const desk = node.desk(room);
    Object.assign(desk, { phase: "idle", hand: null, startAt: 0 });
    desk.mtt.paused = true;
    for (const action of ["distributed-prepare", "distributed-commit", "distributed-release"]) {
      const reply = await node.call(99, action, { checkpoint });
      assert.equal(reply.code, 200, reply.error);
    }
    node.assertDesk(room, true);
  }
});

test("a migrating desk pins the prepared hand, not the old competition or a later publication", async t => {
  const f = await fixture(t);
  const { players, config } = f.start;
  const roster = players.map(p => p.uid);
  const shell = { config: { ...config, distributed: true }, roster, tables: [] };
  const started = await f.call(99, "distributed-start", { ...shell, gameRelease: "other-node" });
  assert.equal(started.code, 200, started.error);
  assert.deepEqual(started.data.tables, []);
  await f.select("v2");
  const tables = [{ gameServerId: "game-server-1", room_id: 81000100, room_index: 1, players }];
  const checkpoint = { digest: "moving-in", version: 1, roster, tables };
  assert.equal((await f.call(99, "distributed-commit", { checkpoint })).code, 409);
  const prepared = await f.call(99, "distributed-prepare", { checkpoint });
  assert.equal(prepared.code, 200, prepared.error);
  await f.select("base");
  const conflicting = { checkpoint: { ...checkpoint, digest: "different" } };
  for (const action of ["distributed-prepare", "distributed-commit"]) {
    assert.equal((await f.call(99, action, conflicting)).code, 409);
  }
  for (const action of ["distributed-prepare", "distributed-commit", "distributed-prepare", "distributed-commit", "distributed-release"]) {
    const reply = await f.call(99, action, { checkpoint });
    assert.equal(reply.code, 200, reply.error);
  }
  f.assertDesk(tables[0].room_id, true);
  const fresh = await f.call(100, "start", { config, players });
  assert.equal(fresh.code, 200, fresh.error);
  f.assertDesk(fresh.data.tables[0].room_id, false);
});
