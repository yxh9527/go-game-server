import test from "node:test";
import assert from "node:assert/strict";
import type { GameRegistry, GameSocket, Logger, RedisCommands } from "../../shared/types.ts";
import { createRegistry } from "../../game-server/src/registry.ts";
import { captureGameState } from "../../game-server/src/wallet/transaction-state.ts";

test("shared registry, logger and Redis boundaries reject untyped keys and fields while preserving generic bind results", () => {
  const registry: GameRegistry = createRegistry(),
    socket: GameSocket = { readyState: 1, send() {} },
    session = { userId: 42, agentId: 7, wallet: 1000, marker: { original: true } };
  const bound = registry.bind(socket, session);
  assert.equal(bound, session);
  assert.equal(bound.marker, session.marker);
  assert.equal(registry.session(socket), session);
  registry.roomPoolState = { nextIndexes: new Map([['[7,"holdem",70]', 1]]), partition: "0/1" };
  const progress: number = registry.roomPoolState.nextIndexes.get('[7,"holdem",70]')!;
  assert.equal(progress, 1);
  const logs: unknown[][] = [],
    logger: Logger = { error: (...values) => logs.push(values) };
  logger.error("failed", new Error("original"), { roomId: 700000 });
  assert.equal(logs.length, 1);
  const verify = async (redis: RedisCommands) => {
    // @ts-expect-error Registry keys are the actual socket objects, not numeric player IDs.
    registry.sessions.set(42, session);
    // @ts-expect-error Arbitrary registry extensions no longer silently become any.
    registry.unreviewedOwner = {};
    // @ts-expect-error Pool allocation progress remains numeric.
    registry.roomPoolState.nextIndexes.set("invalid", "2");
    // @ts-expect-error Shared sockets expose only their declared transport capabilities.
    socket.unreviewedCallback();
    const value = await redis.eval("return ARGV[1]", 0, "reply");
    // @ts-expect-error A raw Redis script response must be interpreted before use as a string.
    const text: string = value;
    void text;
    const sink: Logger = {
      error(...values) {
        // @ts-expect-error Log arguments do not promise message-bearing Error objects.
        values[0].message;
      },
    };
    void sink;
  };
  void verify;
});

test("typed socket keys stay outside financial snapshots while original room/session references and revocation survive rollback", () => {
  const registry = createRegistry(),
    socket: GameSocket = { readyState: 1, send() {} },
    session = { userId: 42, agentId: 7, wallet: 1000, authenticated: true, superseded: false };
  const member = { uid: 42, pos: 0, point: 500 },
    table = { roomId: 700000, roomType: 19, gameId: "holdem", agentId: 7, members: [member] };
  registry.bind(socket, session);
  registry.setTable(table.roomId, table, 7, "holdem");
  const sessions = registry.sessions,
    rooms = registry.roomManager,
    members = table.members,
    snapshot = captureGameState({ registry, wallet: {} });
  member.point = 400;
  session.wallet = 900;
  session.superseded = true;
  session.authenticated = false;
  socket.readyState = 3;
  const lateSocket: GameSocket = { readyState: 1, send() {} },
    lateSession = { userId: 43, agentId: 7, wallet: 25 };
  registry.bind(lateSocket, lateSession);
  registry.setTable(table.roomId, { ...table, members: [] }, 7, "holdem");
  snapshot();
  assert.equal(registry.sessions, sessions);
  assert.equal(registry.roomManager, rooms);
  assert.equal(registry.session(socket), session);
  assert.equal(registry.session(lateSocket), null);
  assert.equal(registry.getTable(table.roomId, 7, "holdem"), table);
  assert.equal(table.members, members);
  assert.equal(table.members[0], member);
  assert.equal(member.point, 500);
  assert.equal(session.wallet, 1000);
  assert.equal(session.superseded, true);
  assert.equal(session.authenticated, false);
  assert.equal(socket.readyState, 3);
  member.point = 450;
  snapshot();
  assert.equal(member.point, 450, "a completed snapshot cannot replay rollback over later work");
});
