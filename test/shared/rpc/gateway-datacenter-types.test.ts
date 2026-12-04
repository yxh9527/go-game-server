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
} from "../../../shared/rpc/utils/dataCenterGrpc.ts";
import { closeGogameStorageClient } from "../../../shared/rpc/utils/gogameStorageGrpc.ts";
import { GatewayRpcProd } from "../../../shared/rpc/implementations/prod/gatewayRpcProd.ts";
import { env, loadEnv } from "../../../shared/rpc/env.ts";
import { rpcAccessFixture } from "../../fixtures/hot-rpc-access.mts";
import { useDataCenterRegistration } from "../../fixtures/data-center-registry.ts";
import type {
  DataCenterMethod,
  DataCenterUnaryClient,
  DataCenterUnaryMethod,
} from "../../../shared/rpc/types/data-center-transport-types.ts";
import type { GatewayReportRecord } from "../../../shared/rpc/types/gateway-prod-types.ts";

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
    failReplay: false,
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
          indexed: !(control.failReplay && operation === "holdemReplayWrite"),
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
  "real old and new gateway modules share the resident data-center transport while a profile request is pending",
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t),
      hot = rpcAccessFixture();
    try {
      f.control.holdLogin = true;
      const transport = await getDataCenterClient();
      hot.write(0);
      const old: typeof import("../../../shared/rpc/implementations/prod/gatewayRpcProd.ts") =
        await hot.load("gatewayRpcProd.ts", 0);
      const pending = new old.GatewayRpcProd().getLoginData(42);
      await f.started;
      hot.write(1);
      const next: typeof old = await hot.load("gatewayRpcProd.ts", 1);
      assert.notEqual(old.GatewayRpcProd, next.GatewayRpcProd);
      assert.equal(await getDataCenterClient(), transport);
      assert.equal((await new next.GatewayRpcProd().getLoginData(43)).userId, 43);
      f.release();
      assert.equal((await pending).userId, 42);
      assert.deepEqual(
        f.calls.map((call) => call.request.userId),
        [42, 43],
      );
    } finally {
      f.release();
      hot.close();
    }
  },
);

test(
  "real gateway report batches each run once, preserve replay fields and continue remaining batches after an ES acknowledgement fails",
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t),
      record: GatewayReportRecord = {
        id: "batch-one",
        userId: 42,
        agentId: 7,
        currency: "CNY",
        roomType: 19,
        roomId: 700000,
        net: 10,
        endedAt: 1800000000000,
        replayOnly: false,
        detail: { firstGameList: [], replay: { currentInningNum: 1 } },
        extra: "preserved",
      };
    f.control.failReplay = true;
    await assert.rejects(f.gateway.writeUserCenter([record]), /ES indexing acknowledgement/);
    assert.deepEqual(
      f.storage.map((call) => call.operation),
      ["holdemReplayWrite", "userCenterWrite", "playerPanelWrite"],
    );
    const replay = f.storage[0].payload as { records: Packet[] };
    assert.equal("replayOnly" in replay.records[0], false);
    assert.equal(replay.records[0].extra, "preserved");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(f.storage.length, 3);
    f.control.failReplay = false;
    f.storage.length = 0;
    assert.deepEqual(await f.gateway.writeUserCenter([{ ...record, id: "batch-two" }]), {
      stored: 1,
      durable: true,
    });
    assert.deepEqual(
      f.storage.map((call) => call.operation),
      ["holdemReplayWrite", "userCenterWrite", "playerPanelWrite"],
    );
  },
);
