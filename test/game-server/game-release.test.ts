import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { GameRuntime, RoomState } from "../../shared/types";
import { bindRoomGame, createGameReleases } from "../../game-server/src/game-release";
import { loadGames } from "../../game-server/src/games/catalog";
import type { CatalogEntry, GameCatalog } from "../../game-server/src/games/catalog-types";
import { createRegistry } from "../../game-server/src/registry";
import { configuredHundredRooms } from "../../game-server/src/core/hundred/subscriptions";
import { captureGameState } from "../../game-server/src/wallet/transaction-state";
import { seatFundingOf } from "../../game-server/src/core/seat/funding-policy";
import * as baccarat from "../../game-server/src/games/baccarat/engine";
import type { BaccaratTable } from "../../game-server/src/games/baccarat/types";

function nextCatalog(base: GameCatalog): GameCatalog {
  const byRoomType = new Map<number, CatalogEntry>();
  const list = base.list.map((game) => {
    const next = Object.create(game, { config: { value: { ...game.config } } }) as CatalogEntry;
    for (const id of game.roomTypes) byRoomType.set(id, next);
    return next;
  });
  return { list, byRoomType };
}

async function fixture(t: TestContext, load?: (id: string, catalog: GameCatalog) => Promise<GameCatalog>) {
  const directory = await mkdtemp(path.join(tmpdir(), "gogame-release-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const base = await loadGames();
  const next = nextCatalog(base);
  const warnings: unknown[][] = [];
  const runtime: GameRuntime = { env: "dev", registry: createRegistry(), configs: [] };
  const releases = createGameReleases(base, {
    directory,
    runtime,
    load: async (root) => ({ loadGames: async () => load ? load(path.basename(root), next) : next }),
    log: { info() {}, warn: (...args: unknown[]) => warnings.push(args) },
  });
  async function select(id: string) {
    await writeFile(path.join(directory, "active.tmp"), `${id}\n`);
    await rename(path.join(directory, "active.tmp"), path.join(directory, "active"));
  }
  function create(roomType: number, roomId = 190000) {
    const game = releases.gameOf(roomType)!;
    return bindRoomGame(game.createTable(roomId, roomType, {}), game);
  }
  return { base, next, releases, runtime, warnings, create, select };
}

const at = 10000;

test("cash desks switch independently, while tournament and scratch games stay on the boot bundle", async (t) => {
  const f = await fixture(t);
  const playing = f.create(19), idle = f.create(19, 190001), tournament = f.create(101);
  f.runtime.registry!.setTable(idle.roomId!, idle, 0, "holdem");
  const members = playing.members, observers = playing.observers;
  const hand = { pot: 500 };
  Object.assign(playing, { phase: "playing", hand, inning: 10 });
  Object.assign(idle, { phase: "starting", startAt: at });
  const before = captureGameState(f.runtime);

  await f.select("v2");
  await f.releases.refresh();
  const old = f.base.byRoomType.get(19), next = f.next.byRoomType.get(19);
  assert.equal(f.releases.gameOf(19, f.create(19, 190002)), next);
  assert.equal(f.releases.atBoundary(playing, at), old);
  assert.equal(f.releases.gameOf(19, playing), old);
  assert.equal(playing.hand, hand);
  assert.equal(f.releases.atBoundary(idle, at - 1), old);
  assert.equal(f.releases.atBoundary(idle, at), next);
  assert.equal(idle.config, next!.config);
  before();
  assert.equal(f.releases.gameOf(19, idle), old, "a failed wallet transaction rolls back the dispatch and config together");
  assert.equal(idle.config, old!.config);
  assert.equal(f.releases.atBoundary(tournament, at), old);
  const matchDesk = f.create(19, 190003);
  Object.assign(matchDesk, { mtt: { id: 1 } });
  assert.equal(f.releases.gameOf(19, matchDesk), old);
  assert.equal(f.releases.pending(matchDesk), false, "match hands must not defer a start for a cash release");
  const slots = f.base.list.find((game) => game.kind === "slots")!;
  assert.equal(f.releases.gameOf(slots.roomTypes[0]), slots);

  Object.assign(playing, { phase: "starting", startAt: at, hand: null, roundAdmission: {} });
  assert.equal(f.releases.atBoundary(playing, at), old);
  delete playing.roundAdmission;
  assert.equal(f.releases.atBoundary(playing, at), next);
  assert.equal(playing.members, members);
  assert.equal(playing.observers, observers);
  assert.equal(playing.inning, 10);
  await f.select("base");
  await f.releases.refresh();
  assert.equal(f.releases.atBoundary(playing, at), old);
});

test("incompatible seat funding rejects the whole release before it reaches a new or existing cash table", async (t) => {
  const f = await fixture(t, async (id, next) => {
    if (id === "good") return next;
    const candidate = nextCatalog(next);
    if (id === "previous") return candidate;
    const game = candidate.byRoomType.get(id === "bad-niuniu" || id === "bad-method" ? 24 : 31)!;
    if (game.kind !== "normal") throw new Error("Expected a seat game");
    if (id === "bad-method") {
      const declared = game.seatFundingMode.bind(game);
      game.seatFundingMode = (mode) => mode === 1 ? "wallet" : declared(mode);
      return candidate;
    }
    game.config.seatFunding = id === "bad-casino" ? "carry-wager" : id === "bad-default"
      ? { default: "carry-net", byPlayMode: { 1: "wallet" } }
      : { default: "carry-net", byPlayMode: { 1: "carry-wager" } };
    return candidate;
  });
  await f.select("previous");
  await f.releases.refresh();
  const old = f.releases.gameOf(31)!;
  const oldNiuniu = f.releases.gameOf(24)!;
  assert.notEqual(old, f.base.byRoomType.get(31));
  const casino = old.createTable(310001, 31, { play_mode: 1 });
  const regular = old.createTable(310002, 31, { play_mode: 0 });
  for (const id of ["bad-casino", "bad-niuniu", "bad-default", "bad-method"]) {
    await f.select(id);
    await f.releases.refresh();
    const selected = f.releases.gameOf(31)!;
    const fresh = selected.createTable(310003, 31, { play_mode: 1 });
    assert.equal(f.releases.gameOf(31, fresh), old);
    assert.equal(seatFundingOf(fresh), "wallet");
    assert.equal(f.releases.gameOf(24), oldNiuniu);
    const niuniu = f.releases.gameOf(24)!.createTable(240001, 24, { play_mode: 1 });
    assert.equal(seatFundingOf(niuniu), "carry-net");
    assert.equal(f.releases.atBoundary(casino, at), old);
    assert.equal(f.releases.atBoundary(regular, at), old);
    assert.equal(f.releases.pending(casino), false);
  }
  assert.equal(f.warnings.length, 4);
  await f.select("good");
  await f.releases.refresh();
  const next = f.next.byRoomType.get(31)!;
  assert.equal(f.releases.atBoundary(casino, at), next);
  assert.equal(f.releases.atBoundary(regular, at), next);
  assert.equal(f.releases.gameOf(31, f.create(31)), next);
});

test("a funding method override cannot bind a new cash table or reclassify an existing one", async (t) => {
  const f = await fixture(t);
  const old = f.base.byRoomType.get(24)!;
  const table = old.createTable(240001, 24, { play_mode: 1 });
  const next = f.next.byRoomType.get(24)!;
  if (next.kind !== "normal") throw new Error("Expected a seat game");
  await f.select("v2");
  await f.releases.refresh();
  const active = f.releases.gameOf(24)!;
  assert.equal(active, next);
  const declared = next.seatFundingMode.bind(next);
  next.seatFundingMode = (mode) => mode === 1 ? "wallet" : declared(mode);
  assert.throws(() => active.createTable(240002, 24, { play_mode: 1 }), /Unauthorized seat funding/);
  assert.equal(seatFundingOf(active.createTable(240003, 24, { play_mode: 987 })), "carry-net");
  assert.equal(f.releases.pending(table), true);
  assert.equal(f.releases.atBoundary(table, at), old);
  assert.equal(table.config, old.config);
  assert.equal(seatFundingOf(table), "carry-net");
  assert.equal(f.releases.pending(table), false);
});

test("hundred rooms keep the old dispatch through bet settlement and preserve their roads and shoe", async (t) => {
  const f = await fixture(t);
  const bairen = f.create(50), shoe = f.create(58) as RoomState & BaccaratTable;
  const ways = bairen.ways, deck = shoe.deck;
  const oldBairen = f.base.byRoomType.get(50)!, nextBairen = f.next.byRoomType.get(50)!;
  const oldShoe = f.base.byRoomType.get(58)!, nextShoe = f.next.byRoomType.get(58)!;
  const result = { inning: 8, winner: 1 };
  const state = (oldBairen.kind === "hundred" && oldBairen.engine.PHASE?.IDLE) || 0;
  const cycle = Promise.resolve();
  Object.assign(bairen, { state, inning: 9, lastResult: result, phaseEndsAt: at, hundredCycleTask: cycle });
  Object.assign(shoe, { state: 7, inning: 8, hundredPhaseIndex: 0, deckPos: 9, lastResult: { settled: false } });
  const io = { broadcast() {}, send() {}, sendUser() {}, forEachPlayer() {} };

  await f.select("v2");
  await f.releases.refresh();
  assert.equal(f.releases.atBoundary(bairen, at), oldBairen);
  assert.equal(f.releases.atBoundary(shoe, at), oldShoe);
  assert.throws(() => baccarat.applyCycle(io, shoe, 8), /unsettled/);
  assert.equal(shoe.inning, 8);

  delete bairen.hundredCycleTask;
  const smartTask = { pendingInning: 8 };
  bairen.smartTasks = new Map([[42, smartTask]]);
  assert.equal(f.releases.atBoundary(bairen, at), oldBairen);
  smartTask.pendingInning = 0;
  assert.equal(f.releases.atBoundary(bairen, at - 1), oldBairen);
  assert.equal(f.releases.atBoundary(bairen, at), nextBairen);
  assert.equal(bairen.lastResult, result);
  assert.equal(bairen.ways, ways);
  assert.equal(bairen.inning, 9);

  shoe.lastResult!.settled = true;
  await baccarat.applyCycle(io, shoe, 8);
  assert.equal(f.releases.atBoundary(shoe, at), nextShoe);
  assert.equal(shoe.deck, deck);
  assert.equal(shoe.deckPos, 9);
  assert.equal(shoe.inning, 9);
  const phase = nextShoe.kind === "hundred" && nextShoe.phasesFor?.(shoe)?.[Number(shoe.hundredPhaseIndex)];
  assert.deepEqual(phase && [phase.state, phase.cycle], [0, 8]);

  f.runtime.configs!.push({ game_room_config_id: 700, room_type: 50, play_mode: 1 });
  assert.equal(oldBairen.kind, "hundred");
  const [created] = configuredHundredRooms(f.runtime, oldBairen, { agentId: 7 });
  assert.equal(f.releases.gameOf(50, created), nextBairen, "old room requests create siblings on the active release");
});

test("an obsolete import and an incompatible release never change the active gameplay", async (t) => {
  let started!: () => void, finish!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const f = await fixture(t, async (id, next) => {
    if (id === "slow") {
      started();
      await gate;
    }
    if (id === "broken") return { ...next, byRoomType: new Map() };
    return next;
  });
  await f.select("slow");
  const pending = f.releases.refresh();
  await entered;
  await f.select("broken");
  assert.equal(f.releases.refresh(), pending);
  finish();
  await pending;
  assert.equal(f.releases.gameOf(19), f.base.byRoomType.get(19));
  await f.releases.refresh();
  assert.equal(f.releases.gameOf(19), f.base.byRoomType.get(19));
  await f.releases.refresh();
  assert.equal(f.warnings.length, 1);
  await f.select("v3");
  await f.releases.refresh();
  assert.equal(f.releases.gameOf(19), f.next.byRoomType.get(19));
});
