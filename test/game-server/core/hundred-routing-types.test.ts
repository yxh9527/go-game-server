import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  createHundredRouting,
  createHundredSubscriptions,
} from "../../../game-server/src/core/hundred-subscriptions.ts";
import type {
  HundredRoutingContext,
  HundredRoutingGame,
  HundredRoutingSession,
} from "../../../game-server/src/core/hundred-routing-types.ts";
import type {
  HundredSubscriptionGame,
  HundredSubscriptionTable,
} from "../../../game-server/src/core/hundred-subscription-types.ts";
import type { GameContext, TableIO } from "../../../game-server/src/core/game-types.ts";
import type {
  MessageSession,
  MessageSocket,
} from "../../../game-server/src/message-processing-types.ts";
import type { GameRuntime, RoomConfig } from "../../../shared/types.ts";
import { createRegistry } from "../../../game-server/src/registry.ts";
import { SEND, PUSH } from "../../../game-server/src/messages.ts";
import { assertHundredAgentOwner } from "../../../shared/game-server-routing.ts";
import { historyFixture } from "../../fixtures/hot-history.mts";

function fixture() {
  const registry = createRegistry(),
    configs: RoomConfig[] = [
      { game_room_config_id: 58, room_type: 58, play_mode: 1, state: 1 },
      { game_room_config_id: 59, room_type: 58, play_mode: 0, state: 1 },
      { game_room_config_id: 45, room_type: 45, play_mode: 0, state: 1 },
    ];
  const runtime: GameRuntime = { registry, configs, config: {} },
    sent: { id: number; payload: unknown }[] = [],
    events: { name: string; value?: unknown }[] = [];
  const io: TableIO = { send() {}, sendUser() {}, forEachPlayer() {}, broadcast() {} };
  const games = new Map<number, HundredRoutingGame & HundredSubscriptionGame>();
  for (const [type, id, kind] of [
    [58, "baccarat", "hundred"],
    [45, "ggl-mjhl", "slots"],
  ] as const) {
    games.set(type, {
      id,
      kind,
      roomTypes: [type],
      createTable(roomId, roomType, cfg) {
        return {
          roomId,
          roomType,
          gameId: id,
          kind,
          cfg,
          playMode: cfg.play_mode,
          roomIndex: Number(cfg.room_index || 0),
          visitors: new Set<number>(),
          people: 0,
        };
      },
      enter(table, session) {
        const row = table as HundredSubscriptionTable;
        row.visitors!.add(Number(session.userId));
        row.people = row.visitors!.size;
      },
      onLeave({ table, session }) {
        const row = table as HundredSubscriptionTable;
        row.visitors!.delete(Number(session.userId));
        row.people = row.visitors!.size;
      },
      siblingRoomPayload: (table) => ({ roomId: table.roomId, roomType: table.roomType }),
      enterSnapshot: (table) => ({ roomId: table.roomId, source: "enter" }),
      multiRoomSnapshot: (table) => ({ roomId: table.roomId, source: "multi" }),
      placeBet(context, body, id) {
        events.push({ name: "bet", value: { context, body, id } });
      },
      ...(kind === "slots"
        ? {
            multiBet(context: GameContext, body: unknown) {
              events.push({ name: "slot-bet", value: { context, body } });
              return { opaque: "result" };
            },
          }
        : {}),
      onMessage(context, id, body) {
        events.push({ name: "message", value: { context, id, body } });
      },
    });
  }
  const gameOf = (type: unknown) => games.get(Number(type)),
    subscriptions = createHundredSubscriptions(
      runtime,
      (type) => gameOf(type),
      () => io,
      () => {},
    );
  const context: HundredRoutingContext = {
    runtime,
    SEND,
    PUSH,
    gameOf,
    subscriptions,
    hundredOwner: async (agentId) => {
      events.push({ name: "owner", value: agentId });
    },
    assertHundredAgentOwner,
    registeredHundredGame: (session) =>
      registry.getTable(session.hundredRoomId, session.agentId, session.hundredGameId)?.kind ===
      "hundred",
    hundredTable: (session, body) =>
      registry.getTable(Number(body.roomId) || 580000, session.agentId, "baccarat"),
    ctxOf(_ws, session, table, body) {
      return { runtime, io, session, table, body: body as GameContext["body"], send() {} };
    },
    send: (_ws, id, payload) => sent.push({ id, payload }),
    sendWalletPoint: (_ws, session) => events.push({ name: "wallet", value: session }),
    processRoomMessage(_ws, _id, payload, session, current) {
      events.push({ name: "room", value: { payload, session, current } });
      return payload;
    },
  };
  const socket: MessageSocket = { readyState: 1, send() {} },
    session: HundredRoutingSession & MessageSession = {
      userId: 42,
      agentId: 7,
      roomId: 700000,
      gameId: "holdem",
      inRoom: true,
      authenticated: true,
      wallet: 1000,
    };
  const routing = createHundredRouting(context);
  return {
    runtime,
    registry,
    configs,
    games,
    subscriptions,
    context,
    socket,
    session,
    routing,
    sent,
    events,
    request: (id: number, body: unknown) =>
      routing.processGameMessage(socket, id, body, session, () => true),
  };
}

test("routing contracts retain unknown wager fields and registration contexts without changing the selected main game", async () => {
  const f = fixture();
  await f.request(SEND.GR_GET_ALL_ROOMS_REQ, { roomType: 58 });
  const list = f.sent.at(-1)!.payload as { roomId: number }[];
  assert.equal(list.length, 2);
  const body = { roomType: 58, roomIds: [list[0].roomId], customData: "2" },
    before = structuredClone(body);
  await f.request(SEND.MB_REG_ROOMS_REQ, body);
  assert.deepEqual(body, before);
  assert.equal((f.sent.at(-1)!.payload as { customData: number }).customData, 2);
  assert.equal(
    (f.sent.at(-1)!.payload as { roomInfos: { source: string }[] }).roomInfos[0].source,
    "multi",
  );
  const map = f.session.hundredSubscriptions!,
    entry = map.get(list[0].roomId)!;
  await f.request(SEND.MB_REG_ROOMS_REQ, { ...body, customData: 1 });
  assert.deepEqual([...entry.contexts], [2, 1]);
  await f.request(SEND.MB_UNREG_ROOMS_REQ, { roomType: 58, customData: 1 });
  assert.equal(f.session.hundredSubscriptions, map);
  assert.deepEqual([...entry.contexts], [2]);
  assert.equal(f.session.roomId, 700000);
  assert.equal(f.session.gameId, "holdem");
  assert.equal(f.session.inRoom, true);
  const verify = () => {
    // @ts-expect-error Contexts stay numeric even if the wire value is a string.
    entry.contexts.add("2");
    // @ts-expect-error Native message IDs retain their numeric protocol contract.
    f.routing.processGameMessage(f.socket, "6127", {}, f.session, () => true);
    // @ts-expect-error Game capabilities must be functions, rather than placeholders.
    createHundredRouting({ ...f.context, gameOf: () => ({ kind: "hundred", placeBet: 42 }) });
  };
  void verify;
});

test("cross-room wagers reject unsubscribed, wrong-type and other-agent targets and slots retain enabled-config checks", async () => {
  const f = fixture(),
    payload = { roomType: 58, roomId: 580000, params: [{ areaId: 1, total: 100 }] };
  await f.request(SEND.MB_ROOM_BET_REQ, payload);
  assert.equal((f.sent.at(-1)!.payload as { code: number }).code, 95041);
  assert.equal(
    f.events.some((event) => event.name === "bet"),
    false,
  );
  f.subscriptions.register(f.session, { roomType: 58, roomIds: [580000], customData: 2 });
  await f.request(SEND.MB_ROOM_BET_REQ, { ...payload, roomType: 59 });
  assert.equal(
    f.events.some((event) => event.name === "bet"),
    false,
  );
  const table = f.registry.getTable(580000, 7, "baccarat")!;
  f.registry.removeTable(580000, 7, "baccarat");
  f.registry.setTable(580000, table, 8, "baccarat");
  await f.request(SEND.MB_ROOM_BET_REQ, payload);
  assert.equal(
    f.events.some((event) => event.name === "bet"),
    false,
  );
  f.registry.removeTable(580000, 8, "baccarat");
  f.registry.setTable(580000, table, 7, "baccarat");
  await f.request(SEND.MB_ROOM_BET_REQ, payload);
  const wager = f.events.find((event) => event.name === "bet")!.value as {
    body: { customData: number };
    context: GameContext;
  };
  assert.equal(wager.body.customData, 2);
  assert.equal(wager.context.table, table);
  assert.equal(wager.context.session, f.session);
  assert.equal(Object.hasOwn(payload, "customData"), false);
  assert.equal(f.events.at(-1)!.name, "wallet");
  f.subscriptions.register(f.session, { roomType: 45, roomIds: [450000], customData: 2 });
  f.configs[2].state = 0;
  const slot = { roomType: 45, roomId: 450000, faceValue: "10" };
  await f.request(SEND.MB_GGLE_BET_REQ, slot);
  assert.equal((f.sent.at(-1)!.payload as { code: number }).code, 95041);
  assert.equal(
    f.events.some((event) => event.name === "slot-bet"),
    false,
  );
  f.configs[2].state = 1;
  await f.request(SEND.MB_GGLE_BET_REQ, slot);
  assert.deepEqual(f.sent.at(-1)!.payload, { opaque: "result" });
  assert.equal(
    (f.events.find((event) => event.name === "slot-bet")!.value as { body: unknown }).body,
    slot,
  );
});

test("selected hundred history and bets require active membership while enter/exit preserve the main room and hydration rules", async () => {
  const f = fixture();
  f.subscriptions.rooms(f.session, { roomType: 58 });
  const selected = f.registry.getTable(580000, 7, "baccarat")!;
  f.subscriptions.select(f.session, selected);
  await f.request(SEND.REQUEST_ONE_RECORD, { roomType: 58, roomId: 590000 });
  assert.deepEqual(f.sent.at(-1)!.payload, { gameRoomId: 590000, list: [] });
  assert.equal(
    f.events.some((event) => event.name === "message"),
    false,
  );
  f.subscriptions.register(f.session, { roomType: 58, roomIds: [590000], customData: 2 });
  await f.request(SEND.REQUEST_ONE_RECORD, { roomType: 58, roomId: 590000 });
  assert.equal(
    (f.events.at(-1)!.value as { context: GameContext }).context.table,
    f.registry.getTable(590000, 7, "baccarat"),
  );
  f.session.hundredInRoom = false;
  const messages = f.events.filter((event) => event.name === "message").length;
  await f.request(SEND.BET, { roomType: 58 });
  assert.equal(f.events.filter((event) => event.name === "message").length, messages);
  f.session.hundredInRoom = true;
  f.routing.leaveHundred(f.socket, f.session);
  assert.equal(f.session.inRoom, true);
  assert.equal(f.session.gameId, "holdem");
  assert.equal(f.session.hundredInRoom, false);
  assert.equal(f.session.hundredSubscriptions!.size, 0);
  f.session.gameId = "baccarat";
  f.session.roomId = 580000;
  f.session.roomHydrating = true;
  await f.request(SEND.ENTER, { roomType: 58, roomId: 580000 });
  assert.equal(f.session.roomHydrating, false);
  assert.equal(f.session.hundredRoomId, 580000);
  f.routing.leaveHundred(f.socket, f.session);
  assert.equal(f.session.inRoom, false);
});

test("real routing replacement preserves subscription owners and old requests keep their original downstream callback after owner lookup waits", async () => {
  const f = fixture(),
    hot = historyFixture([
      fileURLToPath(
        new URL("../../../game-server/src/core/hundred-subscriptions.ts", import.meta.url),
      ),
    ]);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    started = new Promise<void>((resolve) => (entered = resolve));
  let owners = 0;
  const versions: string[] = [];
  f.context.hundredOwner = async () => {
    if (++owners === 1) {
      entered();
      await gate;
    }
  };
  try {
    f.subscriptions.register(f.session, { roomType: 58, roomIds: [580000], customData: 2 });
    const map = f.session.hundredSubscriptions!,
      contexts = map.get(580000)!.contexts;
    hot.write(0);
    const old = (await hot.load(
        0,
        0,
      )) as typeof import("../../../game-server/src/core/hundred-subscriptions.ts"),
      first = old.createHundredRouting({
        ...f.context,
        processRoomMessage() {
          versions.push("old");
        },
      });
    const pending = first.processGameMessage(
      f.socket,
      SEND.SEARCH_MY_POINT,
      { roomType: 58 },
      f.session,
      () => true,
    );
    await started;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      second = next.createHundredRouting({
        ...f.context,
        processRoomMessage() {
          versions.push("new");
        },
      });
    assert.notEqual(old.createHundredRouting, next.createHundredRouting);
    await second.processGameMessage(
      f.socket,
      SEND.SEARCH_MY_POINT,
      { roomType: 58 },
      f.session,
      () => true,
    );
    release();
    await pending;
    assert.deepEqual(versions, ["new", "old"]);
    assert.equal(f.session.hundredSubscriptions, map);
    assert.equal(map.get(580000)!.contexts, contexts);
    assert.deepEqual([...contexts], [2]);
  } finally {
    release();
    hot.close();
  }
});
