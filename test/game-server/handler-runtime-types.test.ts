import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../../game-server/src/create-handler";
import type { HandlerRuntime } from "../../game-server/src/handler-runtime-types";
import type { GameRuntime } from "../../shared/types";
import { createRegistry, findConfig } from "../../game-server/src/registry";
import { createWallet } from "../../game-server/src/wallet/index";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec";
import { SEND, PUSH } from "../../game-server/src/messages";
import { seedRooms } from "../../cache/rpc/seed";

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

test("handler runtime starts with the game catalog and dispatches a ping", async () => {
  const f = fixture();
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
