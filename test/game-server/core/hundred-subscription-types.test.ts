import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { fixtureGameContext } from "../../fixtures/game-context.ts";
import { createRegistry } from "../../../game-server/src/registry.ts";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame.ts";
import { seedRooms } from "../../../cache/rpc/seed.ts";
import type { GameRuntime, RoomState } from "../../../shared/types.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";
import type {
  HundredSubscriptionSession,
  HundredSubscriptionGame,
  HundredSubscriptionGameLookup,
} from "../../../game-server/src/core/hundred-subscription-types.ts";

function fixture() {
  return historyFixture([
    fileURLToPath(
      new URL("../../../game-server/src/core/hundred-subscriptions.ts", import.meta.url),
    ),
  ]);
}

test("typed subscriptions preserve independent panel contexts, the selected room and unsettled bets across replacement", async () => {
  const hot = fixture(),
    game = new BaccaratGame(),
    registry = createRegistry(),
    configs = seedRooms();
  const runtime: GameRuntime = { env: "dev", registry, configs };
  const session: HundredSubscriptionSession & { userId: number; agentId: number; wallet: number } =
    { userId: 42, agentId: 7, wallet: 10000 };
  let credits = 0;
  const io: TableIO = {
    wallet: {
      debit(player: { wallet: number }, amount: number) {
        player.wallet -= amount;
        return { ok: true };
      },
      credit(player: { wallet: number }, amount: number) {
        credits++;
        player.wallet += amount;
        return { ok: true };
      },
      async persist() {},
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer(visit) {
      visit(session);
    },
  };
  // The legacy dispatcher supplies a leave context without send; these two
  // games only consume its table/session/io on that original callback path.
  const gameOf: HundredSubscriptionGameLookup = (type) =>
    type === 58 ? (game as unknown as HundredSubscriptionGame) : null;
  const ioFor = (_table: RoomState) => io;
  try {
    hot.write(0);
    const old = (await hot.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/hundred-subscriptions.ts");
    const control = old.createHundredSubscriptions(runtime, gameOf, ioFor, () => {});
    const rooms = control.rooms(session, { roomType: 58 });
    assert.equal(rooms.length, 5);
    const main = rooms.find((table) => table.playMode === 1)!,
      auxiliary = rooms.find((table) => table.playMode === 0)!;
    control.select(session, main);
    control.register(session, { roomType: 58, roomIds: [auxiliary.roomId], customData: 1 });
    control.register(session, { roomType: 58, roomIds: [auxiliary.roomId], customData: 2 });
    const subscriptions = session.hundredSubscriptions!,
      entry = subscriptions.get(auxiliary.roomId)!,
      contexts = entry.contexts;
    const table = registry.getTable(auxiliary.roomId, 7, "baccarat")!;
    const ctx = fixtureGameContext({ table, session, io, runtime, send() {} });
    assert.equal(game.placeBet(ctx, { params: [{ areaId: 1, total: 100 }] }), true);
    const bets = (table as ReturnType<typeof game.createTable>).playerBets;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old;
    const replacement = next.createHundredSubscriptions(runtime, gameOf, ioFor, () => {});
    assert.equal(session.hundredSubscriptions, subscriptions);
    assert.equal(subscriptions.get(auxiliary.roomId), entry);
    assert.equal(entry.contexts, contexts);
    assert.deepEqual(next.hundredContexts(session, table), [1, 2]);
    assert.equal(replacement.target(session, auxiliary.roomId, 58), table);
    assert.equal(replacement.target(session, auxiliary.roomId, 59), null);
    assert.equal(replacement.context(session, table), 2);
    replacement.unregister(session, { roomType: 58, customData: 1 });
    assert.equal(entry.contexts, contexts);
    assert.deepEqual([...contexts], [2]);
    assert.equal(session.hundredRoomId, main.roomId);
    assert.equal(session.wallet, 9900);
    replacement.unregister(session, { roomType: 58, customData: 2 });
    assert.deepEqual([...session.hundredRoomIds!], [main.roomId]);
    assert.equal(session.hundredInRoom, true);
    assert.equal(replacement.target(session, auxiliary.roomId, 58), null);
    const actual = table as ReturnType<typeof game.createTable>;
    assert.equal(actual.visitors.has(42), false);
    assert.equal(actual.playerSessions.get(42), session);
    assert.equal(actual.playerBets, bets);
    assert.equal(bets.get(42)![0].total, 100);
    actual.lastResult = { player: [3, 4], banker: [0, 1], p: 9, b: 3, areas: [1] };
    await game.engine.applyCycle(io, actual, 6);
    assert.equal(credits, 1);
    assert.equal(session.wallet, 10100);
    assert.equal(actual.playerSessions.has(42), false);
    replacement.leave(session);
    assert.equal(session.hundredInRoom, false);
    assert.equal(subscriptions.size, 0);
    assert.equal((main as ReturnType<typeof game.createTable>).visitors.has(42), false);
  } finally {
    hot.close();
  }
});

test("typed room discovery maps legacy duplicates onto the original active game and isolates agents across replacement", async () => {
  const hot = fixture(),
    game = new BaccaratGame(),
    registry = createRegistry(),
    configs = seedRooms();
  const runtime: GameRuntime = { env: "dev", registry, configs };
  const selected = configs.find(
    (row) => row.room_type === 58 && row.play_mode === 0 && Number(row.room_index) > 1,
  )!;
  assert.ok(selected);
  const id = Number(selected.game_room_config_id) * 10000 + Number(selected.room_index),
    table = game.createTable(id, 58, selected);
  registry.setTable(id, table, 7, game.id);
  table.playerBets.set(42, [{ areaId: 1, total: 100 }]);
  const hand = table.preparedHand,
    deck = table.deck,
    bets = table.playerBets;
  try {
    hot.write(0);
    const old = (await hot.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/hundred-subscriptions.ts");
    const first = old.configuredHundredRooms(runtime, game, { agentId: 7 });
    assert.equal(first.filter((room) => room.playMode === 0).length, 1);
    assert.equal(
      first.find((room) => room.playMode === 0),
      table,
    );
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old;
    assert.equal(
      next
        .configuredHundredRooms(runtime, game, { agentId: 7 })
        .find((room) => room.playMode === 0),
      table,
    );
    const other = next.configuredHundredRooms(runtime, game, { agentId: 8 });
    assert.equal(other.length, 5);
    assert.notEqual(
      other.find((room) => room.playMode === 0),
      table,
    );
    assert.equal(registry.listAgentGameRooms(7, game.id).length, 5);
    assert.equal(registry.listAgentGameRooms(8, game.id).length, 5);
    assert.equal(table.preparedHand, hand);
    assert.equal(table.deck, deck);
    assert.equal(table.playerBets, bets);
    assert.equal(bets.get(42)![0].total, 100);
    const count = registry.tables.size;
    assert.throws(
      () =>
        next.configuredHundredRooms(
          {
            ...runtime,
            config: { game_server_directory: true },
            hundredAgentOwners: new Map([
              [7, { id: "other", slot: 0, address: "127.0.0.1:11042" }],
            ]),
          },
          game,
          { agentId: 7 },
        ),
      /不属于当前实例/,
    );
    assert.equal(registry.tables.size, count);
  } finally {
    hot.close();
  }
});
