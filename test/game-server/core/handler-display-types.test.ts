import test from "node:test";
import assert from "node:assert/strict";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { createHandlerDisplay } from "../../../game-server/src/core/game-history.ts";
import type {
  HandlerDisplayContext,
  HandlerDisplayRuntime,
  HandlerDisplayTable,
  DevelopmentRecordResult,
  DevelopmentHttpRuntime,
} from "../../../game-server/src/core/handler-display-types.ts";
import type {
  MessageSession,
  MessageSocket,
} from "../../../game-server/src/message-processing-types.ts";
import type { GameRuntime, RoomState } from "../../../shared/types.ts";
import type { FairProof } from "../../../game-server/src/core/fair-types.ts";
import * as fair from "../../../game-server/src/core/fair-code.ts";
import { handleLocalRequest } from "../../../cache/game-server/http.ts";
import { SEND, PUSH } from "../../../game-server/src/messages.ts";
import { historyFixture } from "../../fixtures/hot-history.mts";

function fixture() {
  const tables = new Map<string, RoomState>(),
    sent: { id: number; payload: unknown }[] = [],
    calls: { name: string; args: unknown[] }[] = [];
  const runtime: HandlerDisplayRuntime = {
    env: "dev",
    registry: {
      getTable: (id, agent, game) => tables.get(`${agent}/${game}/${id}`) || null,
      listByRoomType: (type) => [...tables.values()].filter((table) => table.roomType === type),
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
    holdemEngine: {
      texasHistoryDetail(...args) {
        calls.push({ name: "holdem", args });
        return null;
      },
    },
    zjhEngine: {
      historyDetail(...args) {
        calls.push({ name: "zjh", args });
        return null;
      },
    },
    sgayEngine: {
      historyDetail(...args) {
        calls.push({ name: "sgay", args });
        return null;
      },
    },
    mahjongEngine: {
      historyDetail(...args) {
        calls.push({ name: "mahjong", args });
        return null;
      },
    },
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
      holeEnd: 2,
      isHoldem: true,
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

test("development history keeps provider priority, original table references and the legacy holdem fallback without production access", () => {
  const f = fixture(),
    zjh: RoomState = { roomId: 700000, roomType: 25, gameId: "zjh", agentId: 7 },
    sgay = { ...zjh, roomType: 32, gameId: "sgay" },
    mahjong = { ...zjh, roomType: 26, gameId: "mahjong" },
    holdem = { ...zjh, roomType: 19, gameId: "holdem" };
  for (const table of [zjh, sgay, mahjong, holdem]) f.tables.set(`7/${table.gameId}/700000`, table);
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
  assert.deepEqual(f.calls.at(-1), { name: "holdem", args: [holdem, 4] });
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
  const f = fixture(),
    hot = historyFixture([
      fileURLToPath(new URL("../../../game-server/src/core/game-history.ts", import.meta.url)),
    ]);
  const req = new IncomingMessage(new Socket()),
    res = new ServerResponse(req),
    providers: string[] = [];
  const payload = { uninterpreted: ["value"] };
  try {
    hot.write(0);
    const old = (await hot.load(
        0,
        0,
      )) as typeof import("../../../game-server/src/core/game-history.ts"),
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
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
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
    assert.notEqual(old.createHandlerDisplay, next.createHandlerDisplay);
    await second.processRoomMessage(f.socket, 5003, payload, f.session, () => true);
    await first.processRoomMessage(f.socket, 5003, payload, f.session, () => true);
    assert.equal(second.handleLocalRequest(req, res), true);
    assert.equal(first.handleLocalRequest(req, res), true);
    assert.deepEqual(providers, ["new-entry", "old-entry", "new-http", "old-http"]);
    assert.equal(f.display.handleLocalRequest(req, res), false);
  } finally {
    req.destroy();
    res.destroy();
    hot.close();
  }
});
