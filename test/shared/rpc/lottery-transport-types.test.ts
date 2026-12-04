import assert from "node:assert/strict";
import test from "node:test";
import * as grpc from "@grpc/grpc-js";
import * as loader from "@grpc/proto-loader";
import { fileURLToPath } from "node:url";
import {
  createLotteryTransport,
  getLotteryClient,
  closeLotteryClients,
} from "../../../shared/rpc/utils/lotteryGrpc.ts";
import { env, loadEnv } from "../../../shared/rpc/env.ts";
import { rpcAccessFixture } from "../../fixtures/hot-rpc-access.mts";
import type {
  LotteryMethod,
  LotteryUnaryClient,
  LotteryUnaryMethod,
} from "../../../shared/rpc/types/lottery-transport-types.ts";

const methods = [
  "Bet",
  "PrePay",
  "RenewReservation",
  "Settlement",
  "GetRoundFinanceState",
  "CancelBet",
  "GetPoolControlDecision",
  "GetBalance",
  "ScratchAction",
] as const;

test("all nine lottery methods preserve client binding, metadata, deadlines and opaque request/response identities", async (t) => {
  t.mock.method(Date, "now", () => 1800000000000);
  for (const withMetadata of [false, true]) {
    const metadata = withMetadata ? new grpc.Metadata() : undefined;
    let calls = 0,
      closed = 0;
    const client: LotteryUnaryClient = {
      close() {
        closed++;
      },
    };
    const request = {
      amount: "10.01",
      currencyCent: "9007199254740993",
      nested: { original: true },
    };
    const response = {
      code: 9,
      currency: "10.01",
      currencyCent: "9007199254740993",
      details: { unchanged: true },
    };
    for (const [index, method] of methods.entries()) {
      const invoke: LotteryUnaryMethod = function (...args) {
        calls++;
        assert.equal(this, client);
        assert.equal(args[0], request);
        if (args.length === 4) {
          assert.equal(args[1], metadata);
          assert.equal(args[2].deadline.getTime(), 1800000000123);
          args[3](null, response);
        } else {
          assert.equal(withMetadata, false);
          assert.equal(args[1].deadline.getTime(), 1800000000123);
          args[2](null, response);
        }
      };
      const name = method[0].toLowerCase() + method.slice(1);
      client[index % 2 ? name : method] = invoke;
      if (index === 0)
        client[name] = () => assert.fail("uppercase method must retain original precedence");
    }
    const transport = createLotteryTransport(client, { metadata, timeoutMs: 123 });
    for (const method of methods) {
      const name = (method[0].toLowerCase() + method.slice(1)) as LotteryMethod;
      assert.equal(await transport[name](request), response);
    }
    assert.equal(calls, 9);
    transport.close();
    assert.equal(closed, 1);
  }
});

test("transport errors preserve original identity, HTTP classification and uncertainty without retrying", async () => {
  const expected: Record<number, number> = {
    3: 400,
    7: 403,
    8: 429,
    9: 409,
    4: 504,
    12: 503,
    14: 503,
  };
  for (const code of [1, 2, 3, 4, 7, 8, 9, 12, 13, 14, 99]) {
    const error = Object.assign(Error("injected transport error"), { code });
    let calls = 0;
    const invoke: LotteryUnaryMethod = function (...args) {
      calls++;
      const callback = args.length === 4 ? args[3] : args[2];
      callback(error);
    };
    const transport = createLotteryTransport({ Bet: invoke });
    await assert.rejects(transport.bet({}), (caught) => {
      assert.equal(caught, error);
      const details = caught as typeof error & { status: number; uncertain: boolean };
      assert.equal(details.status, expected[code] || 503);
      assert.equal(details.uncertain, [1, 2, 4, 13, 14].includes(code));
      return true;
    });
    assert.equal(calls, 1);
  }
});

test("missing methods and malformed business codes reject before a caller can treat the response as confirmed", async () => {
  await assert.rejects(createLotteryTransport({}).bet({}), { code: "LOTTERY_PROTOCOL_MISSING" });
  for (const response of [
    undefined,
    null,
    {},
    0,
    { code: "0" },
    { code: NaN },
    { code: Infinity },
    { code: 0.5 },
  ]) {
    let calls = 0;
    const invoke: LotteryUnaryMethod = function (...args) {
      calls++;
      const callback = args.length === 4 ? args[3] : args[2];
      callback(null, response);
    };
    await assert.rejects(createLotteryTransport({ Bet: invoke }).bet({}), {
      code: "LOTTERY_RESPONSE_INVALID",
    });
    assert.equal(calls, 1);
  }
});

test(
  "old and new real RPC facades share the resident gRPC transport while an original balance call is pending",
  { timeout: 20000 },
  async (t) => {
    const originalConfig = env.config,
      hot = rpcAccessFixture(),
      server = new grpc.Server();
    const definition = loader.loadSync(
      fileURLToPath(new URL("../../../shared/rpc/proto/lottery.proto", import.meta.url)),
      { keepCase: true, longs: String, enums: Number, defaults: true },
    );
    const Service = (grpc.loadPackageDefinition(definition).lottery as grpc.GrpcObject)
      .LotteryService as grpc.ServiceClientConstructor;
    let release!: () => void, notify!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      started = new Promise<void>((resolve) => {
        notify = resolve;
      });
    const received: number[] = [];
    server.addService(Service.service, {
      GetBalance(
        call: grpc.ServerUnaryCall<
          { userId: number },
          { code: number; currency: string; currencyCent: string }
        >,
        reply: grpc.sendUnaryData<{ code: number; currency: string; currencyCent: string }>,
      ) {
        received.push(call.request.userId);
        if (call.request.userId === 42) {
          notify();
          void gate.then(() => reply(null, { code: 0, currency: "10.01", currencyCent: "1001" }));
        } else reply(null, { code: 0, currency: "20.02", currencyCent: "2002" });
      },
    });
    t.after(async () => {
      release();
      await closeLotteryClients();
      loadEnv(originalConfig);
      hot.close();
      await new Promise<void>((resolve) => server.tryShutdown(() => resolve()));
    });
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync("127.0.0.1:0", grpc.ServerCredentials.createInsecure(), (error, value) =>
        error ? reject(error) : resolve(value),
      ),
    );
    loadEnv({
      env: "prod",
      lottery: { agents: { 7: "a", 8: "a" }, nodes: { a: "127.0.0.1:" + port } },
      lottery_timeout_ms: 10000,
    });
    const transport = await getLotteryClient(7);
    assert.equal(await getLotteryClient(8), transport);
    hot.write(0);
    const old: typeof import("../../../shared/rpc/implementations/prod/commonRpcProd.ts") =
      await hot.load("commonRpcProd.ts", 0);
    const first = new old.CommonRpcProd({ lottery: getLotteryClient }),
      pending = first.getBalance(42, 7);
    await started;
    hot.write(1);
    const next: typeof old = await hot.load("commonRpcProd.ts", 1);
    assert.notEqual(old.CommonRpcProd, next.CommonRpcProd);
    const current = new next.CommonRpcProd({ lottery: getLotteryClient });
    assert.equal(await getLotteryClient(7), transport);
    assert.equal(await current.getBalance(43, 8), 2002);
    assert.deepEqual(received, [42, 43]);
    release();
    assert.equal(await pending, 1001);
    assert.deepEqual(received, [42, 43]);
    await closeLotteryClients();
    const reopened = await getLotteryClient(7);
    assert.notEqual(reopened, transport);
    assert.equal(await reopened.getBalance({ userId: 43 }).then((response) => response.code), 0);
  },
);
