import { loadGames } from "../../../game-server/src/games/catalog";
import test from "node:test";
import assert from "node:assert/strict";
import { createRoomQuery } from "../../../game-server/src/core/room/pool";
import type {
  RoomQueryContext,
  RoomQueryRuntime,
  RoomQueryRequest,
  RoomQueryResponse,
  RoomQuerySession,
  RoomQueryTable,
  PoolRoomSummary,
} from "../../../game-server/src/core/room/types";
import type { StoredFairProof } from "../../../game-server/src/core/fair/types";
import type { CarryRecord, CashCarry } from "../../../game-server/src/wallet/types";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import type { GameRuntime } from "../../../shared/types";
import * as routing from "../../../shared/game-server-routing";
import * as fair from "../../../game-server/src/core/fair/fair-code";
import { resolveRoomGameRoute } from "../../../shared/rpc/game-routes";
import * as roomPoolModule from "../../../game-server/src/core/room/pool";
import { bindRoomGame } from "../../../game-server/src/game-release";

const room: PoolRoomSummary = {
  roomId: 700000,
  roomType: 19,
  gameRoomConfigId: 70,
  roomIndex: 0,
  playMode: 0,
  totalPeople: 0,
  humanPeople: 0,
  maxPeople: 7,
  gameId: "holdem",
  leftTime: 100,
};

for (const [roomType, gameId] of [
  [58, "baccarat"], [51, "hundred-zjh"], [52, "hundred-niuniu"],
  [60, "hundred-blackjack"], [62, "hundred-mahjong"],
] as const) test(`${gameId}: the replay proof query uses the authorized live or durable record`, async () => {
  const f = fixture();
  f.runtime.env = "prod";
  const roomId = 1400001, inning = 14, now = Date.now();
  const record: StoredFairProof = {
    proofId: "stored-proof",
    gameRoomId: roomId,
    roomType,
    currentInning: inning,
    createdAt: now,
    finishedAt: now,
    holeCount: 0,
    playerIds: [],
    viewers: [],
    pokerList: [],
    boardCount: 0,
    notarizationCode: "proof",
  };
  f.tables.push({
    roomId,
    agentId: 7,
    gameId,
    roomType,
    hundredHistory: [{ inning, viewers: [] }],
    fairCodes: new Map([[inning, fair.restoreFairProof(record)]]),
  } as RoomQueryTable);
  const request = { action: "fair-code", gameRoomId: roomId, currentInning: inning };
  assert.equal((await f.request(request)).code, 404);
  const subscriber: RoomQuerySession = {
    userId: 42,
    agentId: 7,
    authenticated: true,
    hundredInRoom: true,
    hundredGameId: gameId,
    hundredRoomIds: new Set([roomId]),
  };
  f.sessions.set({}, subscriber);
  assert.equal((await f.request(request)).code, 200);
  subscriber.superseded = true;
  assert.equal((await f.request(request)).code, 404);
  f.setProof({ ...record, viewers: [42], finishedAt: 0 });
  assert.equal((await f.request(request)).code, 404, "a commitment alone is not a completed replay");
  f.setProof({ ...record, viewers: [42] });
  assert.equal((await f.request(request)).code, 200, "a recorded viewer can verify after leaving");
});
function fixture(
  gameOf: RoomQueryContext["gameOf"] = () => ({
    id: "holdem",
    kind: "normal",
    seatFundingMode: () => "carry-wager",
  }),
) {
  const responses: (RoomQueryResponse & { type: string; instanceId?: string })[] = [],
    errors: unknown[][] = [],
    calls: { name: string; values: unknown[] }[] = [];
  const sessions = new Map<unknown, RoomQuerySession>(),
    tables: RoomQueryTable[] = [];
  let carry: CarryRecord | null = null,
    saved: StoredFairProof | null = null;
  const runtime: RoomQueryRuntime = {
    env: "dev",
    config: {},
    configs: [{ game_room_config_id: 70, room_type: 19, state: 1 }],
    gateway: {
      validateToken: async (token, uid) => token === "valid" && uid === 42,
      getLoginData: async () => ({ agentId: 7, currency: { symbol: "USD" } }),
      async fairProof(action, query) {
        calls.push({ name: action, values: [query] });
        return saved;
      },
    },
    registry: {
      sessions,
      getTable(id, agent, game) {
        return (
          tables.find(
            (table) => table.roomId === id && table.agentId === agent && table.gameId === game,
          ) || null
        );
      },
      listAgentGameRooms: (agent) => tables.filter((table) => table.agentId === agent),
    },
    wallet: {
      load(account) {
        account.wallet = 123;
      },
    },
    log: { error: (...values) => errors.push(values) },
  };
  const node = routing.gameServerSlot({});
  const context: RoomQueryContext = {
    runtime: runtime as unknown as GameRuntime,
    gameOf,
    financeRoutes: null,
    gameServerSlot: routing.gameServerSlot,
    assertHundredAgentOwner: routing.assertHundredAgentOwner,
    resolveRoomGameRoute,
    publicGameServerDomain: routing.publicGameServerDomain,
    async hundredOwner(...values) {
      calls.push({ name: "owner", values });
      return node;
    },
    pool: {
      list: () => [room],
      async prepareIndices(...values) {
        calls.push({ name: "prepare", values });
      },
      allocate(...values) {
        calls.push({ name: "allocate", values });
        return room;
      },
    },
    smartBet: {
      async command(...values) {
        calls.push({ name: "smart", values });
        return { myTasks: [] };
      },
    },
    playerPanel: {
      async profile() {
        throw new Error("unexpected profile");
      },
      async records() {
        throw new Error("unexpected records");
      },
    },
    fair,
    cashWallet: {
      async refreshCarry(...values) {
        calls.push({ name: "carry", values });
        return carry;
      },
    },
    userCenter: {
      query(...values) {
        calls.push({ name: "query", values });
        return { records: [] };
      },
    },
  };
  const socket = {
      readyState: 1,
      send(frame: string) {
        responses.push(JSON.parse(frame) as (typeof responses)[number]);
      },
    },
    query = createRoomQuery(context);
  async function request(body: RoomQueryRequest) {
    await query.internalRoomPool(socket, { userId: "42", token: "valid", ...body });
    return responses.at(-1)!;
  }
  return {
    runtime,
    context,
    socket,
    query,
    responses,
    errors,
    calls,
    sessions,
    tables,
    request,
    setCarry(value: CarryRecord | null) {
      carry = value;
    },
    setProof(value: StoredFairProof | null) {
      saved = value;
    },
  };
}

test("a hall request can check a player's authoritative carry before a game socket logs in", async () => {
  const f = fixture();
  const reads: unknown[] = [];
  let carry: CashCarry | null = null;
  const wallet = createAuthoritativeWallet({
    common: {
      async cashRead(account) {
        reads.push(account);
        return { balance: 1000, carry, revision: carry ? 1 : 0, ttlMs: carry ? 300_000 : 0 };
      },
      async cashApply() {
        assert.fail("room pool queries must not write cash");
      },
    },
  });
  const query = createRoomQuery({ ...f.context, cashWallet: wallet });
  const request = async (selection: RoomQueryRequest) => {
    await wallet.run(
      () => query.internalRoomPool(f.socket, { userId: 42, token: "valid", ...selection }),
      { registry: { sessions: new Map(), tables: new Map() } },
    );
    return f.responses.at(-1)!;
  };

  assert.equal((await request({ action: "carry-room" })).data, null);
  assert.equal(
    (await request({ action: "allocate", gameRoomConfigId: 70, roomType: 19 })).code,
    200,
  );
  carry = { token: "other-table", tableKey: "7:holdem:700001", amount: 500, revision: 1 };
  assert.deepEqual((await request({ action: "carry-room" })).data, {
    carryUnresolved: true,
    roomId: 700001,
    roomType: 0,
  });
  assert.equal(
    (await request({ action: "allocate", gameRoomConfigId: 70, roomType: 19 })).code,
    503,
  );
  assert.deepEqual(reads, Array(4).fill({ userId: 42, agentId: 7, currency: "USD" }));
  assert.equal(f.calls.filter(({ name }) => name === "allocate").length, 1);
});

test("an existing carry blocks allocation of regular blackjack but not the wallet-funded casino", async () => {
  const games = loadGames();
  const f = fixture((type) => games.byRoomType.get(Number(type)));
  f.runtime.configs = [
    { room_type: 31, play_mode: 0, game_room_config_id: 3100 },
    { room_type: 31, play_mode: 1, game_room_config_id: 3101 },
  ];
  f.setCarry({
    tableKey: "7:holdem:700000",
    amount: 100,
    token: "held",
    expiresAt: Date.now() + 1000,
  });
  assert.equal(
    (await f.request({ action: "allocate", roomType: 31, gameRoomConfigId: 3100 })).code,
    503,
  );
  assert.equal(
    (await f.request({ action: "allocate", roomType: 31, gameRoomConfigId: 3101 })).code,
    200,
  );
  assert.equal(f.calls.filter((call) => call.name === "carry").length, 1);
});

test("internal query contracts retain unknown input and reject unauthenticated or wrong-room player access before providers run", async () => {
  const f = fixture();
  for (const userId of [0, -1, 1.5, "not a user"])
    assert.equal((await f.request({ userId, action: "list" })).code, 401);
  assert.equal((await f.request({ token: "invalid", action: "allocate" })).code, 401);
  assert.equal(f.calls.length, 0);
  assert.equal(
    (await f.request({ action: "player-profile", roomId: 700000, targetUid: 43 })).code,
    403,
  );
  const viewer: RoomQuerySession = {
    userId: 42,
    agentId: 7,
    roomId: 700000,
    gameId: "holdem",
    inRoom: true,
    authenticated: true,
  };
  f.sessions.set({}, viewer);
  f.tables.push({
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    members: [],
    observers: [],
  });
  f.context.playerPanel.profile = async (...values) => {
    f.calls.push({ name: "profile", values });
    throw Object.assign(new Error("target forbidden"), { status: 403 });
  };
  assert.equal(
    (await f.request({ action: "player-profile", roomId: "700000", targetUid: "43" })).code,
    403,
  );
  assert.equal(f.calls.at(-1)!.values[0], viewer);
  assert.equal(f.calls.at(-1)!.values[2], 43);
  viewer.loginRole = "hundred";
  assert.equal((await f.request({ action: "player-records", roomId: 700000 })).code, 403);
  viewer.loginRole = "primary";
  f.context.playerPanel.records = async (...values) => {
    f.calls.push({ name: "records", values });
    throw Object.assign(new Error("gone"), { status: 404 });
  };
  assert.equal(
    (
      await f.request({
        action: "player-records",
        roomId: 700000,
        targetUid: "43",
        pageNum: 0,
        pageSize: 0,
      })
    ).code,
    404,
  );
  assert.deepEqual(f.calls.at(-1)!.values.slice(2), [43, 1, 10]);
  viewer.superseded = true;
  assert.equal((await f.request({ action: "player-profile", roomId: 700000 })).code, 403);
  f.socket.readyState = 3;
  const count = f.responses.length;
  await f.request({ action: "list" });
  assert.equal(f.responses.length, count);
  const verify = () => {
    // @ts-expect-error Internal replies use JSON text on the original socket.
    f.query.internalRoomPool({ readyState: 1, send: (frame: Buffer) => frame }, {});
    const request: RoomQueryRequest = { roomIndex: "3" };
    // @ts-expect-error Incoming room index has not been normalized by the request contract.
    const index: number = request.roomIndex;
    void index;
  };
  void verify;
});

test("room-history detail is read from the authenticated current holdem room", async () => {
  const game = loadGames().byRoomType.get(19)!;
  const f = fixture((type) => (Number(type) === 19 ? game : null));
  const viewer: RoomQuerySession = {
    userId: 42,
    agentId: 7,
    roomId: 700000,
    gameId: "holdem",
    inRoom: true,
    authenticated: true,
  };
  const table = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    members: [],
    observers: [],
    createdAt: Date.now(),
    smallBlind: 10,
    bigBlind: 20,
    initialBet: 20,
    history: [
      {
        innerEndTime: Date.now(),
        gameRoomId: 700000,
        currentInningNum: 3,
        firstGameList: [],
        secondGameList: [],
        roundEvents: [],
      },
    ],
  };
  bindRoomGame(table, game);
  f.sessions.set({}, viewer);
  f.tables.push(table);

  assert.equal(
    (await f.request({ action: "room-history-detail", roomId: 700000, roomType: 19, inningNum: 3 }))
      .code,
    200,
  );
  const result = f.responses.at(-1)!.data as { exploitsInfoMsgs: unknown[] };
  assert.equal(result.exploitsInfoMsgs.length, 1);

  assert.equal(
    (await f.request({ action: "room-history-detail", roomId: 700001, roomType: 19, inningNum: 3 }))
      .code,
    403,
  );
  viewer.loginRole = "hundred";
  assert.equal(
    (await f.request({ action: "room-history-detail", roomId: 700000, roomType: 19, inningNum: 3 }))
      .code,
    403,
  );
});

test("allocation and carry lookup reuse the original owned room and preserve config, draining and provider error boundaries", async () => {
  const f = fixture();
  f.runtime.config = { game_server_directory: true };
  const listed = await f.request({ action: "list" });
  assert.equal(listed.instanceId, routing.gameServerSlot({}).id);
  assert.equal((listed.data as PoolRoomSummary[])[0].roomId, room.roomId);
  const carry = {
    tableKey: "7:holdem:700000",
    amount: 100,
    token: "original",
    revision: 1,
    expiresAt: Date.now() + 1000,
  };
  f.setCarry(carry);
  assert.equal((await f.request({ action: "carry-room" })).code, 200);
  assert.equal(
    (await f.request({ action: "allocate", roomType: 19, gameRoomConfigId: 70, roomIndex: "3" }))
      .code,
    200,
  );
  assert.equal(
    f.calls.some((call) => call.name === "allocate"),
    false,
  );
  f.setCarry({ ...carry, tableKey: "7:holdem:710000" });
  assert.equal(
    (await f.request({ action: "allocate", roomType: 19, gameRoomConfigId: 70 })).code,
    503,
  );
  assert.equal(
    (await f.request({ action: "carry-room" })).data &&
      (f.responses.at(-1)!.data as { carryUnresolved: boolean }).carryUnresolved,
    true,
  );
  f.setCarry(null);
  f.runtime.gameServerDraining = true;
  assert.equal(
    (await f.request({ action: "allocate", roomType: 19, gameRoomConfigId: 70 })).code,
    503,
  );
  f.runtime.gameServerDraining = false;
  assert.equal(
    (await f.request({ action: "allocate", roomType: 19, gameRoomConfigId: 70, roomIndex: "3" }))
      .code,
    200,
  );
  assert.deepEqual(
    f.calls.slice(-3).map((call) => call.name),
    ["prepare", "owner", "allocate"],
  );
  assert.equal(f.calls.at(-1)!.values[2], "3");
  assert.equal(
    (await f.request({ action: "allocate", roomType: 19, gameRoomConfigId: 999 })).code,
    404,
  );
  f.context.pool.prepareIndices = async () => {
    throw new Error("private backend detail");
  };
  const failed = await f.request({ action: "allocate", roomType: 19, gameRoomConfigId: 70 });
  assert.equal(failed.code, 503);
  assert.notEqual(failed.error, "private backend detail");
  assert.equal(f.errors.at(-1)![1], "private backend detail");
});

test("fair proof reads retain production authority and caller scope while dev-only wallet and query paths keep original validation", async () => {
  const f = fixture();
  assert.equal((await f.request({ action: "wallet" })).code, 200);
  assert.deepEqual(f.responses.at(-1)!.data, { walletAmount: 123 });
  assert.equal(
    (
      await f.request({
        action: "user-center",
        kind: "hands",
        page: 1,
        size: 10,
        startTime: 0,
        endTime: 100,
      })
    ).code,
    200,
  );
  assert.equal(f.calls.at(-1)!.name, "query");
  assert.equal((f.calls.at(-1)!.values[0] as { currency: string }).currency, "USD");
  assert.equal(
    (
      await f.request({
        action: "user-center",
        kind: "hands",
        page: 0,
        size: 10,
        startTime: 0,
        endTime: 100,
      })
    ).code,
    400,
  );
  assert.equal(
    (await f.request({ action: "fair-code", gameRoomId: 0, currentInning: 1 })).code,
    400,
  );
  const record: StoredFairProof = {
    gameRoomId: 700000,
    roomType: 19,
    currentInning: 1,
    createdAt: Date.now(),
    finishedAt: Date.now(),
    holeCount: 0,
    playerIds: [42],
    viewers: [42],
    revealed: [],
    revealedCards: [],
    boardCount: 0,
    pokerList: [],
    notarizationCode: "proof",
  };
  f.tables.push({
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    members: [],
    observers: [],
    fairCodes: new Map([[1, fair.restoreFairProof(record)]]),
  } as RoomQueryTable);
  assert.equal(
    (await f.request({ action: "fair-code", gameRoomId: 700000, currentInning: 1 })).code,
    200,
  );
  f.runtime.env = "prod";
  assert.equal(
    (await f.request({ action: "fair-code", gameRoomId: 700000, currentInning: 1 })).code,
    404,
    "local proof cannot override absent authority",
  );
  f.setProof(record);
  assert.equal(
    (
      await f.request({
        action: "fair-code",
        gameRoomId: "700000",
        currentInning: "1",
        roomType: "19",
      })
    ).code,
    200,
  );
  assert.deepEqual(f.calls.at(-1)!.values, [
    { agentId: 7, userId: 42, roomId: 700000, inning: 1, roomType: 19 },
  ]);
  const casinoRecord = { ...record, gameRoomId: 31100000, roomType: 31 };
  f.tables.push({
    roomId: 31100000,
    roomType: 31,
    agentId: 7,
    gameId: "blackjack",
    playMode: 1,
    members: [],
    observers: [],
    fairCodes: new Map([[1, fair.restoreFairProof(casinoRecord)]]),
  } as RoomQueryTable);
  f.setProof(casinoRecord);
  assert.equal(
    (
      await f.request({
        action: "fair-code",
        gameRoomId: 31100000,
        currentInning: 1,
        roomType: 31,
      })
    ).code,
    200,
    "production casino blackjack proofs use the original viewer/room-scoped persistence path",
  );
  assert.deepEqual(f.calls.at(-1)!.values, [
    { agentId: 7, userId: 42, roomId: 31100000, inning: 1, roomType: 31 },
  ]);
  f.setProof({ ...record, viewers: [43] });
  assert.equal(
    (await f.request({ action: "fair-code", gameRoomId: 700000, currentInning: 1 })).code,
    404,
  );
  assert.equal((await f.request({ action: "wallet" })).code, 400);
  assert.equal((await f.request({ action: "user-center" })).code, 400);
});

test("in-flight allocation retains its provider while a separate query uses its own provider and the current registry", async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    versions: string[] = [];
  try {
    const oldContext = {
      ...f.context,
      pool: {
        ...f.context.pool,
        async prepareIndices() {
          await gate;
        },
        allocate() {
          versions.push("old");
          return room;
        },
      },
    };
    const old = roomPoolModule as typeof import("../../../game-server/src/core/room/pool"),
      before = old.createRoomQuery(oldContext);
    const pending = before.internalRoomPool(f.socket, {
      userId: 42,
      token: "valid",
      action: "allocate",
      roomType: 19,
      gameRoomConfigId: 70,
    });
    const next = roomPoolModule,
      after = next.createRoomQuery({
        ...f.context,
        pool: {
          ...f.context.pool,
          allocate() {
            versions.push("new");
            return room;
          },
        },
      });
    await after.internalRoomPool(f.socket, {
      userId: 42,
      token: "valid",
      action: "allocate",
      roomType: 19,
      gameRoomConfigId: 70,
    });
    release();
    await pending;
    assert.deepEqual(versions, ["new", "old"]);
    assert.equal(f.responses.length, 2);
    assert.ok(f.responses.every((response) => response.code === 200));
    // Resolve the real lazy hundred-lobby import against the relocated factory and its held version.
    f.runtime.configs = [];
    await after.internalRoomPool(f.socket, { userId: 42, token: "valid", action: "hundred-list" });
    assert.deepEqual(f.responses.at(-1)!.data, []);
    assert.equal((await f.request({ action: "smart-bet", request: { action: "list" } })).code, 200);
    assert.equal(f.calls.at(-1)!.name, "smart");
    assert.equal((await f.request({ action: "hundred-owner" })).code, 200);
    assert.deepEqual(f.calls.at(-1)!.values, [7, true]);
  } finally {
    release();
  }
});

test("room lookup returns only the requested pool when candidates are requested", async () => {
  const f = fixture();
  const args = { action: "carry-room", includeCandidates: true, gameRoomConfigId: 70, roomType: 19 };
  assert.deepEqual((await f.request(args)).data, [room]);
  assert.deepEqual((await f.request({ ...args, gameRoomConfigId: 71 })).data, []);
  assert.deepEqual((await f.request({ ...args, roomType: 24 })).data, []);
  assert.equal((await f.request({action: "carry-room"})).data, null);
});

test("resume lookup excludes expired, settled and unrelated seats without returning player data", async () => {
  const f = fixture();
  const owner = { userId: 42, agentId: 7, currency: "USD", wallet: 200 };
  const chair = { uid: 42, disconnected: true, departureSession: owner, hole: [1, 2] };
  const table: RoomQueryTable = {
    kind: "normal",
    roomId: 700002,
    roomType: 19,
    playMode: 1,
    agentId: 7,
    gameId: "holdem",
    cfg: { game_room_config_id: 70 },
    members: [chair],
    hand: { statsPlayers: [chair] },
  };
  f.tables.push(table);
  const query = () => f.request({ action: "resume-seat", roomId: 9999 });
  assert.equal((await f.request({ action: "resume-seat", token: "invalid" })).code, 401);
  assert.deepEqual((await query()).data, [
    {
      roomId: 700002,
      roomType: 19,
      playMode: 1,
      gameRoomConfigId: 70,
      roomIndex: 2,
    },
  ]);
  for (const override of [
    { hand: null },
    { hand: { settled: true, statsPlayers: [chair] } },
    { hand: { statsPlayers: [] } },
    { members: [] },
    { members: [{ ...chair, disconnected: false }] },
    { members: [{ ...chair, bot: true }] },
    { members: [{ ...chair, pendingDeparture: true }] },
    { members: [{ ...chair, departureSession: { ...owner, currency: "CNY" } }] },
    { members: [{ ...chair, departureSession: { ...owner, agentId: 8 } }] },
    { agentId: 8 },
    { closing: true },
    { retired: true },
    { roundAdmission: {} },
    { expiresAt: Date.now() - 1 },
    { roomType: 50 },
    { roomType: 61 },
    { roomType: 63 },
  ]) {
    f.tables[0] = { ...table, ...override };
    assert.deepEqual((await query()).data, []);
  }
  assert.equal(f.calls.length, 0);
});
