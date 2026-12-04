import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../../game-server/src/create-handler.ts";
import type { HandlerRuntime } from "../../game-server/src/handler-runtime-types.ts";
import type { GameRuntime } from "../../shared/types.ts";
import { createRegistry, findConfig } from "../../game-server/src/registry.ts";
import { createWallet } from "../../game-server/src/wallet/index.ts";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";
import { rel as hotRel } from "../../shared/hot-import.ts";
import { rel as gameRel } from "../../game-server/src/rel.ts";
import { seedRooms } from "../../cache/rpc/seed.ts";

function fixture() {
  const registry = createRegistry(),
    wallet = createWallet({ mode: "local", local_balance: 1000 }),
    errors: unknown[][] = [];
  const runtime: GameRuntime = {
    env: "dev",
    registry,
    wallet,
    configs: seedRooms(),
    findConfig,
    log: { info() {}, warn() {}, error: (...values: unknown[]) => errors.push(values) },
  };
  const frames: NonNullable<ReturnType<typeof decodeFrame>>[] = [],
    socket = {
      readyState: 1,
      send(raw: Buffer) {
        const frame = decodeFrame(raw);
        if (frame) frames.push(frame);
      },
      close() {
        this.readyState = 3;
      },
    };
  const cfg = runtime.configs!.find((row) => row.room_type === 19)!,
    roomId = Number(cfg.game_room_config_id) * 10000 + Number(cfg.room_index || 0);
  return {
    runtime,
    registry,
    wallet,
    errors,
    frames,
    socket,
    roomId,
    credentials: { userId: 9910042, userToken: "local-only", roomId },
  };
}

test("handler runtime contract names resident capabilities and supports the original omitted hot version", async () => {
  const f = fixture();
  assert.equal(f.runtime.hotVersion, undefined);
  const handler = await createHandler(f.runtime);
  assert.equal(handler.games.list.length, 21);
  await handler.onMessage(f.socket, encodeFrame(SEND.PING));
  assert.equal(f.frames.at(-1)!.msgid, PUSH.PING);
  const verify = () => {
    // @ts-expect-error A resident handler runtime requires its registry and wallet capabilities.
    const missing: HandlerRuntime = { env: "dev", log: { error() {} } };
    void missing;
    const typed = f.runtime as unknown as HandlerRuntime;
    // @ts-expect-error The persist capability cannot be replaced with a data field.
    typed.wallet.persist = 42;
    // @ts-expect-error Environment names retain the production/development contract.
    typed.env = "local";
  };
  void verify;
});

test("hot and game-local imports retain their original undefined-version fallback and held dependency version", async () => {
  const parent = new URL("../../game-server/src/create-handler.ts", import.meta.url).href;
  const hot = await hotRel<typeof import("../../game-server/src/messages.ts")>(
    parent,
    "./messages.ts",
    undefined,
  );
  const game = await gameRel<typeof import("../../game-server/src/messages.ts")>(
    parent,
    "./messages.ts",
    undefined,
  );
  assert.equal(hot.SEND.ROOM_LOGIN, 1105);
  assert.deepEqual(hot.SEND, game.SEND);
  assert.deepEqual(hot.PUSH, game.PUSH);
  const linked = new URL(parent);
  linked.searchParams.set("v", "runtime-held-parent");
  const before = await hotRel<typeof hot>(linked.href, "./messages.ts", undefined),
    after = await hotRel<typeof hot>(linked.href, "./messages.ts", "later");
  assert.equal(before, after);
  assert.equal(before.SEND.ROOM_LOGIN, 1105);
});

test("strict handler replacement retains the original wallet, registry, connection, live hand and game defaults", async () => {
  const f = fixture(),
    before = await createHandler(f.runtime);
  await before.onMessage(f.socket, encodeFrame(SEND.ROOM_LOGIN, f.credentials));
  await before.onMessage(
    f.socket,
    encodeFrame(SEND.SEND_JOIN_ROOM, { roomId: f.roomId, roomType: 19 }),
  );
  const session = f.registry.session(f.socket)!,
    table = f.registry.getTable(f.roomId, session.agentId, session.gameId)!;
  assert.ok(table);
  const sessions = f.registry.sessions,
    members = table.members,
    hand = { marker: "accepted" },
    game = before.games.byRoomType.get(19),
    balance = session.wallet;
  table.hand = hand;
  table.phase = "playing";
  f.runtime.hotVersion = "typed-runtime-after";
  const after = await createHandler(f.runtime);
  assert.equal(f.runtime.wallet, f.wallet);
  assert.equal(f.runtime.registry, f.registry);
  assert.equal(f.registry.sessions, sessions);
  assert.equal(f.registry.session(f.socket), session);
  assert.equal(f.registry.getTable(f.roomId, session.agentId, session.gameId), table);
  assert.equal(table.hand, hand);
  assert.equal(table.members, members);
  assert.equal(after.games.byRoomType.get(19), game);
  await before.onMessage(f.socket, encodeFrame(SEND.PING));
  await after.onMessage(f.socket, encodeFrame(SEND.ROOM_PING));
  assert.deepEqual(
    f.frames.slice(-2).map((frame) => frame.msgid),
    [PUSH.PING, PUSH.ROOM_PING],
  );
  assert.equal(session.wallet, balance);
  assert.equal(f.socket.readyState, 1);
});

test("failed score persistence keeps original fault details without retrying or reversing an accepted join", async () => {
  const f = fixture(),
    failure = Error("original score save failed");
  let writes = 0;
  f.wallet.persist = async () => {
    writes++;
    throw failure;
  };
  const handler = await createHandler(f.runtime);
  await handler.onMessage(f.socket, encodeFrame(SEND.ROOM_LOGIN, f.credentials));
  await handler.onMessage(
    f.socket,
    encodeFrame(SEND.SEND_JOIN_ROOM, { roomId: f.roomId, roomType: 19 }),
  );
  const all = f.errors.flatMap((values) => {
      try {
        return [
          JSON.parse(String(values[0])) as {
            event?: string;
            player?: { roomId?: number };
            room?: { roomId?: number };
            error?: { message?: string };
          },
        ];
      } catch {
        return [];
      }
    }),
    logs = all.filter((row) => row.event === "save-score-failed");
  assert.equal(writes, 1);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].player!.roomId, f.roomId);
  assert.equal(logs[0].error!.message, failure.message);
  assert.equal(
    all.find((row) => row.event === "game-room-exception-detail")!.room!.roomId,
    f.roomId,
  );
  const session = f.registry.session(f.socket)!;
  assert.equal(session.inRoom, true);
  assert.equal(session.wallet, 1000);
  await handler.onMessage(f.socket, encodeFrame(SEND.PING));
  assert.equal(writes, 1);
  assert.equal(session.wallet, 1000);
});
