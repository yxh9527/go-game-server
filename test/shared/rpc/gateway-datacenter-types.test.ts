import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import * as grpc from "@grpc/grpc-js";
import * as loader from "@grpc/proto-loader";
import { fileURLToPath } from "node:url";
import {
  createDataCenterTransport,
  getDataCenterClient,
  closeDataCenterClient,
} from "../../../shared/rpc/utils/dataCenterGrpc";
import { closeGogameStorageClient } from "../../../shared/rpc/utils/gogameStorageGrpc";
import { GatewayRpcProd } from "../../../shared/rpc/implementations/prod/gatewayRpcProd";
import { env, loadEnv } from "../../../shared/rpc/env";
import { useDataCenterRegistration } from "../../fixtures/data-center-registry";
import type {
  DataCenterMethod,
  DataCenterUnaryClient,
  DataCenterUnaryMethod,
  GatewayRoomHistoryRecord,
} from "../../../shared/types";

test("all thirteen data-center methods preserve raw responses, client binding, deadlines and original error classification", async (t) => {
  t.mock.method(Date, "now", () => 1800000000000);
  const methods = [
    "Authenticate",
    "GetLoginData",
    "ValidateToken",
    "GetPlayer",
    "GetRecords",
    "GetRecordDetail",
    "GetGameList",
    "GetValue",
    "SetValue",
    "UpdatePlayerAvatarAndGender",
    "UserLock",
    "UserUnLock",
    "GetSesson",
  ] as const;
  const client: DataCenterUnaryClient = {
    close() {
      closed++;
    },
  };
  const request = { userId: 42 },
    response = { code: "uninterpreted", data: { original: true } };
  let calls = 0,
    closed = 0;
  for (const [index, method] of methods.entries()) {
    const invoke: DataCenterUnaryMethod = function (input, options, done) {
      calls++;
      assert.equal(this, client);
      assert.equal(input, request);
      assert.equal(options.deadline.getTime(), 1800000000123);
      done(null, response);
    };
    const name = method[0].toLowerCase() + method.slice(1);
    client[index % 2 ? name : method] = invoke;
    if (index === 0) client[name] = () => assert.fail("uppercase method must retain precedence");
  }
  const transport = createDataCenterTransport(client, { timeoutMs: 123 });
  for (const method of methods)
    assert.equal(
      await transport[(method[0].toLowerCase() + method.slice(1)) as DataCenterMethod](request),
      response,
    );
  assert.equal(calls, 13);
  transport.close();
  assert.equal(closed, 1);
  for (const value of [undefined, null, false, 0, ""]) {
    const invoke: DataCenterUnaryMethod = (_input, _options, done) => done(null, value);
    await assert.rejects(createDataCenterTransport({ Authenticate: invoke }).authenticate({}), {
      status: 503,
    });
  }
  for (const [code, status] of [
    [3, 400],
    [5, 404],
    [7, 403],
    [4, 504],
    [12, 503],
    [14, 503],
    [99, 503],
  ]) {
    const error = Object.assign(Error("injected"), { code });
    let attempts = 0;
    const invoke: DataCenterUnaryMethod = (_input, _options, done) => {
      attempts++;
      done(error);
    };
    await assert.rejects(
      createDataCenterTransport({ Authenticate: invoke }).authenticate({}),
      (caught) => {
        assert.equal(caught, error);
        assert.equal((caught as typeof error & { status: number }).status, status);
        return true;
      },
    );
    assert.equal(attempts, 1);
  }
});

type Packet = Record<string, unknown>;
type Handler = (
  call: grpc.ServerUnaryCall<Packet, Packet>,
  reply: grpc.sendUnaryData<Packet>,
) => void;
function service(file: string, name: string) {
  const definition = loader.loadSync(
    fileURLToPath(new URL("../../../shared/rpc/proto/" + file, import.meta.url)),
    { keepCase: true, longs: String, enums: Number, defaults: true },
  );
  return (grpc.loadPackageDefinition(definition).datacenter as grpc.GrpcObject)[
    name
  ] as grpc.ServiceClientConstructor;
}
async function fixture(t: TestContext) {
  const previous = env.config,
    server = new grpc.Server(),
    calls: { method: string; request: Packet }[] = [],
    storage: { operation: string; payload: unknown }[] = [];
  const control = {
    authCode: 0,
    authUser: 42,
    loginCode: 0,
    loginMismatch: false,
    tokenCode: 0,
    valid: true,
    holdLogin: false,
    failRoomHistory: false,
  };
  let release!: () => void, notify!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      notify = resolve;
    });
  const handlers: Record<string, Handler> = {
    Authenticate(call, reply) {
      calls.push({ method: "auth", request: structuredClone(call.request) });
      reply(null, {
        code: control.authCode,
        success: true,
        userId: control.authUser,
        isReEnter: true,
        message: "auth-message",
      });
    },
    GetLoginData(call, reply) {
      calls.push({ method: "login", request: structuredClone(call.request) });
      const respond = () =>
        reply(null, {
          code: control.loginCode,
          profile: {
            userId: control.loginMismatch ? 99 : Number(call.request.userId),
            agentId: 7,
            topAgentId: 1,
            userName: "player",
            userIcon: 8,
            currency: { currencyId: 1, symbol: "CNY", currencyRate: 1 },
          },
        });
      if (control.holdLogin && Number(call.request.userId) === 42) {
        notify();
        void gate.then(respond);
      } else respond();
    },
    ValidateToken(call, reply) {
      calls.push({ method: "token", request: structuredClone(call.request) });
      reply(null, { code: control.tokenCode, valid: control.valid });
    },
    GetRecords(call, reply) {
      calls.push({ method: "records", request: structuredClone(call.request) });
      reply(null, { code: 0, data: [], total: "9007199254740993" });
    },
    GetRecordDetail(call, reply) {
      calls.push({ method: "detail", request: structuredClone(call.request) });
      reply(null, {
        code: 0,
        found: true,
        data: { roundID: "original-round", userId: 42, gameId: 19 },
      });
    },
  };
  server.addService(service("datacenter.proto", "DataCenterService").service, handlers);
  const storageHandlers: Record<string, Handler> = {
    Call(call, reply) {
      assert.equal(call.metadata.get("x-gogame-storage-token")[0], "isolated-gateway-test");
      const operation = String(call.request.operation),
        payload = JSON.parse(String(call.request.payload)) as { records: unknown[] };
      storage.push({ operation, payload });
      reply(null, {
        phase: "result",
        payload: JSON.stringify({
          indexed: !(control.failRoomHistory && operation === "roomHistoryWrite"),
          durable: true,
          stored: payload.records.length,
        }),
      });
    },
  };
  server.addService(service("gogame.proto", "GogameStorageService").service, storageHandlers);
  t.after(() => {
    release();
    closeDataCenterClient();
    closeGogameStorageClient();
    loadEnv(previous);
    server.forceShutdown();
  });
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync("127.0.0.1:0", grpc.ServerCredentials.createInsecure(), (error, value) =>
      error ? reject(error) : resolve(value),
    ),
  );
  t.after(useDataCenterRegistration(port));
  loadEnv({
    env: "prod",
    data_center_token: "isolated-gateway-test",
    data_center_timeout_ms: 10000,
  });
  return { control, calls, storage, started, release, gateway: new GatewayRpcProd() };
}

test(
  "real gateway identity checks, zero wallet projection and original history request normalization remain intact",
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t),
      gateway = f.gateway;
    assert.deepEqual(await gateway.authenticate("token", 42), {
      success: true,
      userId: 42,
      isReEnter: true,
      message: "auth-message",
    });
    f.control.authUser = 43;
    assert.equal((await gateway.authenticate("token", 42)).success, false);
    const profile = await gateway.getLoginData(42);
    assert.equal(profile.agentId, 7);
    assert.equal(profile.walletAmount, 0);
    assert.equal(profile.userIcon, 8);
    assert.equal((profile.currency as { symbol: string }).symbol, "CNY");
    f.control.loginMismatch = true;
    await assert.rejects(gateway.getLoginData(42), /identity mismatch/);
    f.control.loginMismatch = false;
    f.control.loginCode = 3;
    await assert.rejects(gateway.getLoginData(42), { status: 503 });
    f.control.loginCode = 7;
    await assert.rejects(gateway.getLoginData(42), { status: 403 });
    assert.equal(await gateway.validateToken("token", 42), true);
    f.control.tokenCode = 9;
    assert.equal(await gateway.validateToken("token", 42), false);
    f.control.tokenCode = 3;
    await assert.rejects(gateway.validateToken("token", 42), { status: 503 });
    const records = await gateway.getRecords({
      userId: "42",
      symbol: "holdem",
      currency: "CNY",
      gameId: "19",
      startTime: "12",
      endTime: "34",
      page: -1,
      size: 999,
    });
    assert.equal(records.total, "9007199254740993");
    const query = f.calls.find((call) => call.method === "records")!.request;
    assert.equal(query.UserId, "42");
    assert.equal(query.Page, 1);
    assert.equal(query.Size, 100);
    assert.equal(query.StartTime, "12");
    assert.equal(query.EndTime, "34");
    assert.equal(query.GameId, 19);
    assert.equal(
      (await gateway.getRecordDetail({ recordId: 123, userId: "42", gameId: "19" })).found,
      true,
    );
    assert.deepEqual(f.calls.find((call) => call.method === "detail")!.request, {
      recordId: "123",
      userId: 42,
      gameId: 19,
    });
  },
);

test(
  "gateway instances share data-center transport while another profile request is pending",
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    try {
      f.control.holdLogin = true;
      const transport = await getDataCenterClient();
      const pending = new GatewayRpcProd().getLoginData(42);
      await f.started;
      assert.equal(await getDataCenterClient(), transport);
      assert.equal((await new GatewayRpcProd().getLoginData(43)).userId, 43);
      f.release();
      assert.equal((await pending).userId, 42);
      assert.deepEqual(
        f.calls.map((call) => call.request.userId),
        [42, 43],
      );
    } finally {
      f.release();
    }
  },
);

test(
  "real gateway room history writes once and requires a durable ES acknowledgement",
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t),
      record: GatewayRoomHistoryRecord = {
        id: "42e215ef-0b78-4a36-9cdf-0f23b1427c86:1",
        agentId: 7,
        gameId: "holdem",
        roomType: 19,
        roomId: 700000,
        roomInstanceId: "42e215ef-0b78-4a36-9cdf-0f23b1427c86",
        inningId: "42e215ef-0b78-4a36-9cdf-0f23b1427c86:1",
        inning: 1,
        createdAt: 1799999999000,
        endedAt: 1800000000000,
        currency: "CNY",
        playMode: 0,
        privateRoom: false,
        room: {},
        players: [{ uid: 42, handPais: [1, 2] }],
        publicResult: {},
        detailsByUser: { "42": { replay: { currentInningNum: 1 } } },
        extra: "preserved",
      };
    f.control.failRoomHistory = true;
    await assert.rejects(f.gateway.writeRoomHandHistory([record]), /room history acknowledgement/);
    assert.deepEqual(f.storage.map((call) => call.operation), ["roomHistoryWrite"]);
    assert.equal((f.storage[0].payload as { records: Packet[] }).records[0].extra, "preserved");
    f.control.failRoomHistory = false;
    f.storage.length = 0;
    assert.deepEqual(await f.gateway.writeRoomHandHistory([record]), {
      stored: 1,
      durable: true,
      indexed: true,
    });
    assert.deepEqual(f.storage.map((call) => call.operation), ["roomHistoryWrite"]);
  },
);
