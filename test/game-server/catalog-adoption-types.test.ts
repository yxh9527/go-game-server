import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadGames, gameOf, adoptGameRooms } from "../../game-server/src/games/catalog.ts";
import type { CatalogAdoptionContext } from "../../game-server/src/games/catalog-adoption-types.ts";
import type { CatalogEntry, CatalogGame } from "../../game-server/src/games/catalog-types.ts";
import type { GameRuntime, RoomState } from "../../shared/types.ts";
import { createRegistry } from "../../game-server/src/registry.ts";
import { createPlayerPanel } from "../../game-server/src/core/player-panel.ts";
import * as features from "../../game-server/src/core/room-features.ts";
import { seedRooms } from "../../cache/rpc/seed.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

async function fixture() {
  const games = await loadGames("typed-room-adoption"),
    registry = createRegistry(),
    configs = seedRooms();
  const runtime: GameRuntime = { env: "dev", registry, configs, log: { error() {} } },
    playerPanel = await createPlayerPanel(runtime);
  const context: CatalogAdoptionContext = {
    runtime,
    gameOf: (type) => gameOf(games, type),
    playerPanel,
    features,
  };
  function room(type: number, id = 700000) {
    const game = gameOf(games, type)!;
    const cfg = configs.find((row) => row.room_type === type)!;
    assert.ok(cfg);
    const table = game.createTable(id, type, { ...cfg, room_index: id % 10000 });
    table.agentId = 7;
    registry.setTable(id, table, 7, game.id);
    return table;
  }
  return { games, registry, runtime, context, room };
}

test("catalog adoption refreshes real slot configuration and seat policy while preserving room, hand, members, stats and clocks", async () => {
  const f = await fixture(),
    seat = f.room(25),
    holdem = f.room(19, 710000),
    slots = f.room(61, 720000),
    hundred = f.room(50, 730000);
  seat.members.push({ uid: 42, pos: 2, point: 1000 });
  seat.hand = { marker: "live" };
  seat.phase = "playing";
  features.initializeRoomStats(seat);
  features.syncMembers(seat);
  const hand = seat.hand,
    members = seat.members,
    person = members[0],
    stats = seat.roomFeatures,
    players = stats.players,
    created = seat.createdAt,
    deadline = seat.expiresAt;
  seat.roomRules = { maxPeople: 123 };
  holdem.playMode = 0;
  holdem.cfg.play_mode = 0;
  const history = slots.history,
    oldConfig = { ...slots.config };
  slots.config = oldConfig;
  const hundredRules = hundred.roomRules;
  adoptGameRooms(f.context);
  assert.equal(f.registry.getTable(seat.roomId, 7, "zjh"), seat);
  assert.equal(seat.hand, hand);
  assert.equal(seat.members, members);
  assert.equal(seat.members[0], person);
  assert.equal(seat.roomFeatures, stats);
  assert.equal(stats.players, players);
  assert.equal(seat.createdAt, created);
  assert.equal(seat.expiresAt, deadline);
  assert.equal(person.point, 1000);
  assert.notEqual(seat.roomRules.maxPeople, 123);
  assert.deepEqual(seat.roomRules, gameOf(f.games, 25)!.roomPolicy!(seat));
  assert.equal(holdem.playMode, 1);
  assert.equal(slots.config, gameOf(f.games, 61)!.config);
  assert.notEqual(slots.config, oldConfig);
  assert.equal(slots.history, history);
  assert.equal(hundred.roomRules, hundredRules);
});

test("catalog capability contracts describe the real games and keep specialized adapters separate from arbitrary metadata", async () => {
  const f = await fixture();
  for (const id of ["zjh", "niuniu", "sss", "blackjack", "sgay", "mahjong"])
    assert.equal(typeof f.games.list.find((game) => game.id === id)!.roomPolicy, "function");
  for (const type of [61, 63]) {
    const game = gameOf(f.games, type);
    if (game) {
      assert.equal(typeof game.multiBet, "function");
      assert.equal(typeof game.multiRoomSnapshot, "function");
    }
  }
  const game = gameOf(f.games, "19");
  assert.equal(game, gameOf(f.games, 101));
  assert.equal(gameOf(f.games, "invalid"), null);
  const verify = () => {
    // @ts-expect-error Adoption needs the actual profile synchronization capability.
    adoptGameRooms({ ...f.context, playerPanel: { syncRoomBots: 42 } });
    // @ts-expect-error Seat policy returns structured capacity, rather than a string.
    const invalid: CatalogGame = { ...game!, roomPolicy: () => "seven" };
    void invalid;
    // @ts-expect-error Catalog lookup no longer produces an untyped string.
    const name: string = gameOf(f.games, 19);
    void name;
  };
  void verify;
});

test("adoption preserves original branch order and reports provider failure without replacing state or continuing into later rooms", async () => {
  const f = await fixture(),
    first = f.room(25),
    later = f.room(61, 710000),
    failure = Error("profile sync failed"),
    calls: RoomState[] = [];
  const before = later.config,
    hand = { marker: "accepted" };
  first.hand = hand;
  assert.throws(
    () =>
      adoptGameRooms({
        ...f.context,
        playerPanel: {
          syncRoomBots(table) {
            calls.push(table as RoomState);
            throw failure;
          },
        },
      }),
    (error) => error === failure,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0], first);
  assert.equal(first.hand, hand);
  assert.equal(later.config, before);
  assert.equal(f.registry.getTable(first.roomId, 7, first.gameId), first);
  const competition: RoomState = {
    roomId: 1010000,
    roomType: 101,
    gameId: "holdem",
    kind: "normal",
    cfg: { play_mode: 0 },
    playMode: 0,
    members: [],
    observers: [],
  };
  f.registry.setTable(competition.roomId, competition, 7, "holdem");
  adoptGameRooms(f.context);
  assert.equal(competition.playMode, 0);
});

test("actual catalog replacement adopts new policy on the same resident room while unchanged default instances remain shared", async () => {
  const f = await fixture(),
    table = f.room(25),
    hand = { marker: "original" },
    hot = historyFixture([
      fileURLToPath(new URL("../../game-server/src/games/catalog.ts", import.meta.url)),
    ]);
  table.hand = hand;
  const members = table.members,
    base = gameOf(f.games, 25)!,
    replacement: CatalogEntry = { ...base, roomPolicy: () => ({ maxPeople: 3, randomSit: false }) };
  try {
    hot.write(0);
    const old = (await hot.load(0, 0)) as typeof import("../../game-server/src/games/catalog.ts");
    old.adoptGameRooms(f.context);
    const stats = table.roomFeatures,
      players = stats.players;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old;
    assert.notEqual(old.adoptGameRooms, next.adoptGameRooms);
    next.adoptGameRooms({
      ...f.context,
      gameOf: (type) => (Number(type) === 25 ? replacement : gameOf(f.games, type)),
    });
    assert.equal(table.roomRules.maxPeople, 3);
    assert.equal(table.hand, hand);
    assert.equal(table.members, members);
    assert.equal(table.roomFeatures, stats);
    assert.equal(stats.players, players);
    assert.equal(f.registry.getTable(table.roomId, 7, "zjh"), table);
    assert.equal(gameOf(f.games, 25), base);
    old.adoptGameRooms(f.context);
    assert.deepEqual(table.roomRules, base.roomPolicy!(table));
    assert.equal(table.hand, hand);
  } finally {
    hot.close();
  }
});
