import test from "node:test";
import assert from "node:assert/strict";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createHandlerDisplay } from "../../../game-server/src/core/history/game-history";
import { bindRoomGame } from "../../../game-server/src/game-release";
import type {
  HandlerDisplayContext,
  HandlerDisplayRuntime,
  HandlerDisplayTable,
  DevelopmentRecordResult,
  DevelopmentHttpRuntime,
} from "../../../game-server/src/core/history/handler-display-types";
import type { MessageSession, MessageSocket } from "../../../game-server/src/types";
import type { GameRuntime, RoomState } from "../../../shared/types";
import type { FairProof } from "../../../game-server/src/core/fair/types";
import * as fair from "../../../game-server/src/core/fair/fair-code";
import { handleLocalRequest } from "../../../cache/game-server/http";
import { SEND, PUSH } from "../../../game-server/src/messages";
import * as gameHistoryModule from "../../../game-server/src/core/history/game-history";

function fixture() {
  const tables = new Map<string, RoomState>(),
    sent: { id: number; payload: unknown }[] = [],
    calls: { name: string; args: unknown[] }[] = [];
  const runtime: HandlerDisplayRuntime = {
    env: "dev",
    registry: {
      tables,
      listAgentGameRooms: (agent) =>
        [...tables.values()].filter((table) => table.agentId === agent) as HandlerDisplayTable[],
    },
  };
  const context: HandlerDisplayContext = {
    runtime: runtime as unknown as GameRuntime,
    SEND,
    PUSH,
    fair,
    roomEntry: {
      async processRoomMessage(...args) {
        calls.push({ name: "entry", args });
        return "entry-result";
      },
    },
    send: (_ws, id, payload) => sent.push({ id, payload }),
    localHttp: null,
  };
  const socket: MessageSocket = { readyState: 1, send() {} },
    session: MessageSession = {
      userId: 42,
      agentId: 7,
      roomId: 700000,
      gameId: "holdem",
      authenticated: true,
    };
  const display = createHandlerDisplay(context);
  return {
    runtime,
    context,
    tables,
    sent,
    calls,
    socket,
    session,
    display,
    request: (id: number, payload: unknown = {}) =>
      display.processRoomMessage(socket, id, payload, session, () => true),
  };
}

test("proof display retains agent scope, ambiguous room rejection and original hidden-card visibility", async () => {
  const f = fixture(),
    record: FairProof = {
      gameRoomId: 700000,
      roomType: 19,
      currentInning: 1,
      createdAt: Date.now(),
      finishedAt: Date.now(),
      holeCount: 1,
      playerIds: [42, 43],
      viewers: new Set([42]),
      revealed: new Set(),
      boardCount: 0,
      notarizationCode: "commit",
      pokerList: [42, 43].map((uid, index) => ({
        ownerUid: uid,
        deckIndex: index,
        secretKey: "secret-" + uid,
        encryptedStr: "encrypted-" + uid,
        pokerInfo: JSON.stringify({
          index: index + 10,
          position: index + 1,
          action: "hole",
          currentInning: 1,
          gameRoomId: 700000,
          flop: false,
          turn: false,
          river: false,
        }),
      })),
    };
  const table: HandlerDisplayTable = {
    roomId: 700000,
    roomType: 19,
    gameId: "holdem",
    agentId: 7,
    currentInning: 1,
    fairCodes: new Map([[1, record]]),
  };
  f.tables.set("7/holdem/700000", table as unknown as RoomState);
  f.tables.set("8/holdem/700000", { ...table, agentId: 8 } as unknown as RoomState);
  await f.request(SEND.SEND_BLOCKCHAIN_INFO, { currentInning: "1" });
  const detail = f.sent.at(-1)!.payload as {
    pokerList: { secretKey: string; pokerInfo: string }[];
  };
  assert.equal(detail.pokerList[0].secretKey, "secret-42");
  assert.equal(detail.pokerList[1].secretKey, "");
  assert.ok(JSON.parse(detail.pokerList[1].pokerInfo).index < 0);
  assert.equal(record.pokerList[1].secretKey, "secret-43");
  await f.request(SEND.SEND_BLOCKCHAIN_VERIFY);
  assert.deepEqual((f.sent.at(-1)!.payload as { handPais: number[] }[])[0].handPais, [10]);
  f.tables.set("7/zjh/700000", { roomId: 700000, roomType: 25, agentId: 7, gameId: "zjh" });
  await f.request(SEND.SEND_BLOCKCHAIN_INFO, { currentInning: 1 });
  assert.deepEqual(f.sent.at(-1)!.payload, {
    currentInning: 1,
    notarizationCode: "",
    pokerList: [],
    roomConfig: "{}",
  });
  await f.request(SEND.SEND_BLOCKCHAIN_INFO, { currentInning: 1, roomType: "19" });
  assert.equal((f.sent.at(-1)!.payload as { pokerList: unknown[] }).pokerList.length, 2);
  table.closing = true;
  await f.request(SEND.SEND_BLOCKCHAIN_VERIFY, { roomType: 19 });
  assert.deepEqual(f.sent.at(-1)!.payload, []);
  table.closing = false;
  f.session.authenticated = false;
  await f.request(SEND.SEND_BLOCKCHAIN_VERIFY, { roomType: 19 });
  assert.deepEqual(f.sent.at(-1)!.payload, []);
  assert.equal(f.calls.length, 0);
});

test("casino blackjack verification requests return its authorized room proof over the native messages", async () => {
  const f = fixture(),
    currentInning = 4,
    roomId = 31100000,
    record: FairProof = {
      gameRoomId: roomId,
      roomType: 31,
      currentInning,
      createdAt: Date.now(),
      finishedAt: Date.now(),
      holeCount: 0,
      playerIds: [42, 43],
      viewers: new Set([42, 43]),
      revealed: new Set(),
      revealedCards: new Set([0, 1, 2]),
      boardCount: 0,
      notarizationCode: "casino-shoe-commitment",
      pokerList: Array.from({ length: 4 }, (_, deckIndex) => ({
        deckIndex,
        secretKey: "secret-" + deckIndex,
        encryptedStr: "encrypted-" + deckIndex,
        pokerInfo: JSON.stringify({
          index: 10 + deckIndex,
          position: -1,
          action: "",
          currentInning,
          gameRoomId: roomId,
          flop: false,
          turn: false,
          river: false,
        }),
      })),
    };
  f.session.roomId = roomId;
  f.session.gameId = "blackjack";
  f.tables.set("7/blackjack/31100000", {
    roomId,
    roomType: 31,
    gameId: "blackjack",
    agentId: 7,
    currentInning,
    fairCodes: new Map([[currentInning, record]]),
  } as unknown as RoomState);

  await f.request(SEND.SEND_BLOCKCHAIN_VERIFY, { roomId, roomType: 31 });
  assert.deepEqual(f.sent.at(-1)!.payload, [
    {
      gameRoomId: roomId,
      roomType: 31,
      currentInning,
      status: 10,
      endTime: new Date(record.finishedAt).toISOString(),
      handPais: [],
      notarizationCode: "",
    },
  ]);

  await f.request(SEND.SEND_BLOCKCHAIN_INFO, { roomId, roomType: 31, currentInning });
  const detail = f.sent.at(-1)!.payload as {
    roomType: number;
    notarizationCode: string;
    pokerList: { secretKey: string; pokerInfo: string }[];
  };
  assert.equal(detail.roomType, 31);
  assert.equal(detail.notarizationCode, "casino-shoe-commitment");
  assert.deepEqual(
    detail.pokerList.map((card) => card.secretKey),
    ["secret-0", "secret-1", "secret-2", ""],
  );

  f.session.userId = 99;
  await f.request(SEND.SEND_BLOCKCHAIN_INFO, { roomId, roomType: 31, currentInning });
  assert.deepEqual(f.sent.at(-1)!.payload, {
    currentInning,
    notarizationCode: "",
    pokerList: [],
    roomConfig: "{}",
  });
});

test("development history keeps provider priority, original table references and the legacy holdem fallback without production access", () => {
  const f = fixture(),
    zjh: RoomState = { roomId: 700000, roomType: 25, gameId: "zjh", agentId: 7 },
    sgay = { ...zjh, roomType: 32, gameId: "sgay" },
    mahjong = { ...zjh, roomType: 26, gameId: "mahjong" },
    holdem = { ...zjh, roomType: 19, gameId: "holdem" };
  for (const [priority, table] of [...[zjh, sgay, mahjong, holdem].entries()].reverse()) {
    const game = {
      kind: "normal",
      developmentHistory: {
        priority,
        unscoped: table === holdem,
        read(...args: unknown[]) {
          f.calls.push({ name: table.gameId!, args });
          return null;
        },
      },
    };
    f.tables.set(`7/${table.gameId}/700000`, bindRoomGame(table, game));
  }
  assert.equal(f.display.getDevHoldemRecordDetail(700000, 1, 42, 7), null);
  assert.deepEqual(f.calls.at(-1), { name: "zjh", args: [zjh, 1, 42] });
  assert.equal(f.calls.length, 1, "a selected provider returning null cannot fall through");
  f.tables.delete("7/zjh/700000");
  f.display.getDevHoldemRecordDetail(700000, 2, 42, 7);
  assert.deepEqual(f.calls.at(-1), { name: "sgay", args: [sgay, 2, 42] });
  f.tables.delete("7/sgay/700000");
  f.display.getDevHoldemRecordDetail(700000, 3, 42, 7);
  assert.deepEqual(f.calls.at(-1), { name: "mahjong", args: [mahjong, 3, 42] });
  f.display.getDevHoldemRecordDetail(700000, 4);
  assert.deepEqual(f.calls.at(-1), { name: "holdem", args: [holdem, 4, undefined] });
  const before = f.calls.length;
  assert.equal(f.display.getDevHoldemRecordDetail(700000, 4, 42, 99), null);
  assert.equal(
    f.calls.length,
    before,
    "a scoped request cannot fall back to another agent's holdem room",
  );
  f.runtime.env = "prod";
  const count = f.calls.length;
  assert.equal(f.display.getDevHoldemRecordDetail(700000, 1, 42, 7), null);
  assert.equal(f.calls.length, count);
  const verify = () => {
    // @ts-expect-error The internal development reader receives numeric parsed identifiers.
    f.display.getDevHoldemRecordDetail("700000", 1);
    // @ts-expect-error A typed history result is not an arbitrary display string.
    const detail: string = f.display.getDevHoldemRecordDetail(700000, 1);
    void detail;
  };
  void verify;
});

test("actual development HTTP preserves token checks, trusted agent selection, no-store and its original unscoped fallback", async (t) => {
  const calls: unknown[][] = [],
    detail: DevelopmentRecordResult = { exploitsInfoMsgs: [] };
  const owner: DevelopmentHttpRuntime = {
    gateway: {
      validateToken: async (token) => token === "valid",
      getLoginData: async () => ({ agentId: "7" }),
    },
    getDevHoldemRecordDetail(...args) {
      calls.push(args);
      return detail;
    },
  };
  const server = createServer((req, res) => {
    if (!handleLocalRequest(owner as unknown as GameRuntime, req, res)) {
      res.statusCode = 418;
      res.end("unhandled");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}/internal/dev/holdem-record-detail?roomId=700000&inningNum=1`;
  for (const token of ["", "invalid"]) {
    const response = await fetch(base + "&userId=42&token=" + token);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    await response.text();
  }
  assert.equal(calls.length, 0);
  const response = await fetch(base + "&userId=42&token=valid");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { code: 0, data: detail });
  assert.deepEqual(calls.at(-1), [700000, 1, 42, 7]);
  const legacy = await fetch(base);
  assert.equal(legacy.status, 200);
  await legacy.text();
  assert.deepEqual(calls.at(-1), [700000, 1, undefined, undefined]);
  owner.getDevHoldemRecordDetail = () => {
    throw Error("private failure");
  };
  const failed = await fetch(base);
  assert.equal(failed.status, 404);
  assert.deepEqual(await failed.json(), { code: 404, data: null });
  const wrong = await fetch(base, { method: "POST" });
  assert.equal(wrong.status, 418);
  await wrong.text();
});

test("actual display replacement retains original downstream and HTTP providers on the same resident runtime", async () => {
  const f = fixture();
  const req = new IncomingMessage(new Socket()),
    res = new ServerResponse(req),
    providers: string[] = [];
  const payload = { uninterpreted: ["value"] };
  try {
    const old =
        gameHistoryModule as typeof import("../../../game-server/src/core/history/game-history"),
      first = old.createHandlerDisplay({
        ...f.context,
        roomEntry: {
          async processRoomMessage(_ws, _id, body, session) {
            assert.equal(body, payload);
            assert.equal(session, f.session);
            providers.push("old-entry");
          },
        },
        localHttp: {
          handleLocalRequest(runtime, request, response) {
            assert.equal(runtime, f.context.runtime);
            assert.equal(request, req);
            assert.equal(response, res);
            providers.push("old-http");
            return true;
          },
        },
      });
    const next = gameHistoryModule,
      second = next.createHandlerDisplay({
        ...f.context,
        roomEntry: {
          async processRoomMessage() {
            providers.push("new-entry");
          },
        },
        localHttp: {
          handleLocalRequest() {
            providers.push("new-http");
            return true;
          },
        },
      });
    await second.processRoomMessage(f.socket, 5003, payload, f.session, () => true);
    await first.processRoomMessage(f.socket, 5003, payload, f.session, () => true);
    assert.equal(second.handleLocalRequest(req, res), true);
    assert.equal(first.handleLocalRequest(req, res), true);
    assert.deepEqual(providers, ["new-entry", "old-entry", "new-http", "old-http"]);
    assert.equal(f.display.handleLocalRequest(req, res), false);
  } finally {
    req.destroy();
    res.destroy();
  }
});
