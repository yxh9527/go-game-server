import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { Metadata } from "@grpc/grpc-js";
import { createStorageTransport } from "../../../shared/rpc/utils/gogameStorageGrpc.ts";
import { createLotteryTransport } from "../../../shared/rpc/utils/lotteryGrpc.ts";
import { CommonRpcProd } from "../../../shared/rpc/implementations/prod/commonRpcProd.ts";
import type {
  StorageClient,
  StorageMessage,
  StorageRequest,
  StorageRpcError,
  StorageMatchDocument,
} from "../../../shared/rpc/types/storage-transport-types.ts";
import type { LotteryUnaryMethod } from "../../../shared/rpc/types/lottery-transport-types.ts";

function fixture() {
  const events = new EventEmitter(),
    writes: StorageRequest[] = [],
    deadlines: Date[] = [];
  const metadata = new Metadata();
  metadata.set("x-gogame-storage-token", "isolated-test");
  let cancelled = 0,
    ended = 0,
    calls = 0,
    response: StorageMessage | undefined = { phase: "result", payload: '{"stored":1}' },
    error: StorageRpcError | undefined;
  const stream = {
    on: events.on.bind(events),
    write(message: StorageRequest) {
      writes.push(message);
    },
    end() {
      ended++;
    },
    cancel() {
      cancelled++;
    },
  };
  const client: StorageClient = {
    Call(request, headers, options, reply) {
      calls++;
      assert.equal(headers, metadata);
      deadlines.push(options.deadline);
      assert.equal(request.operation, "inspect");
      reply(error, response);
    },
    MatchTransaction(headers, options) {
      assert.equal(headers, metadata);
      deadlines.push(options.deadline);
      return stream;
    },
    close() {},
  };
  return {
    transport: createStorageTransport(client, {
      metadata,
      timeoutMs: 123,
      transactionTimeoutMs: 456,
    }),
    events,
    writes,
    deadlines,
    cancelled: () => cancelled,
    ended: () => ended,
    calls: () => calls,
    setResponse: (value: StorageMessage | undefined) => {
      response = value;
    },
    setError: (value: StorageRpcError) => {
      error = value;
    },
  };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("storage unary JSON results stay unknown until interpreted, preserve deadlines and reject corrupt or missing envelopes", async (t) => {
  t.mock.method(Date, "now", () => 1800000000000);
  const f = fixture();
  assert.deepEqual(await f.transport.call("inspect", { requestId: "original" }), { stored: 1 });
  assert.equal(f.deadlines[0].getTime(), 1800000000123);
  f.setResponse({ phase: "result", payload: "not-json" });
  await assert.rejects(f.transport.call("inspect"), { status: 503 });
  f.setResponse(undefined);
  await assert.rejects(f.transport.call("inspect"), { status: 503 });
  const error = Object.assign(Error("permission denied"), { code: 7 });
  f.setError(error);
  await assert.rejects(f.transport.call("inspect"), (caught) => {
    assert.equal(caught, error);
    assert.equal((caught as StorageRpcError).status, 403);
    return true;
  });
  assert.equal(f.calls(), 4);
});

test("a streamed callback retains its result and mutable snapshot but waits for committed acknowledgement", async (t) => {
  t.mock.method(Date, "now", () => 1800000000000);
  const f = fixture(),
    result = { saved: true };
  let release!: () => void, notify!: () => void, observed: StorageMatchDocument | undefined;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    working = new Promise<void>((resolve) => {
      notify = resolve;
    });
  let finished = false;
  const pending = f.transport.withMatch(9, async (document) => {
    observed = document;
    notify();
    await gate;
    document.row.state = 4;
    document.state.outbox.push({ event: "finish" });
    return result;
  });
  void pending.then(() => {
    finished = true;
  });
  f.events.emit("data", {
    phase: "snapshot",
    payload: JSON.stringify({ row: { id: 9, state: 1 }, state: { registrations: {}, outbox: [] } }),
  });
  await working;
  assert.equal(f.writes.length, 1);
  assert.equal(finished, false);
  assert.equal(f.deadlines[0].getTime(), 1800000000456);
  release();
  await tick();
  assert.equal(f.writes.length, 2);
  assert.equal(f.writes[1].operation, "commit");
  assert.equal(finished, false);
  assert.equal(JSON.parse(f.writes[1].payload).row.state, 4);
  assert.equal(observed!.row.state, 4);
  assert.equal(f.ended(), 1);
  f.events.emit("data", { phase: "committed", payload: "null" });
  f.events.emit("end");
  assert.equal(await pending, result);
  assert.equal(finished, true);
  assert.equal(f.cancelled(), 0);
});

test("absent matches skip work while malformed snapshots, callback rejection and missing commit acknowledgement cancel once", async () => {
  const absent = fixture();
  let work = 0;
  const missing = absent.transport.withMatch(404, () => {
    work++;
    return "unexpected";
  });
  absent.events.emit("data", { phase: "absent", payload: "null" });
  absent.events.emit("end");
  assert.equal(await missing, null);
  assert.equal(work, 0);
  assert.equal(absent.writes.length, 1);
  assert.equal(absent.cancelled(), 0);
  for (const payload of [
    "null",
    JSON.stringify({ row: { id: 10 }, state: { registrations: {}, outbox: [] } }),
    JSON.stringify({ row: { id: 9 }, state: { registrations: {}, outbox: {} } }),
  ]) {
    const f = fixture(),
      pending = f.transport.withMatch(9, () => {
        work++;
        return "unexpected";
      });
    f.events.emit("data", { phase: "snapshot", payload });
    await assert.rejects(pending);
    f.events.emit("end");
    await tick();
    assert.equal(f.cancelled(), 1);
    assert.equal(f.writes.length, 1);
  }
  assert.equal(work, 0);
  const failed = fixture(),
    error = Error("callback failed");
  const failure = failed.transport.withMatch(9, () => {
    throw error;
  });
  failed.events.emit("data", {
    phase: "snapshot",
    payload: JSON.stringify({ row: { id: 9 }, state: { registrations: {}, outbox: [] } }),
  });
  await assert.rejects(failure, (caught) => caught === error);
  assert.equal(failed.cancelled(), 1);
  assert.equal(failed.writes.length, 1);
  const lost = fixture(),
    unconfirmed = lost.transport.withMatch(9, () => "must not be reported as committed");
  lost.events.emit("data", {
    phase: "snapshot",
    payload: JSON.stringify({ row: { id: 9 }, state: { registrations: {}, outbox: [] } }),
  });
  await tick();
  assert.equal(lost.writes.length, 2);
  lost.events.emit("end");
  await assert.rejects(unconfirmed, /未确认提交/);
  assert.equal(lost.cancelled(), 1);
});

test("scratch facade preserves authority errors and distinguishes unknown financial outcome from invalid decoded shapes", async () => {
  const input = {
    agent: 7,
    userId: 42,
    gameId: 91061,
    level: 1,
    currency: "CNY",
    roomId: 700000,
    gameRoomId: 1700000,
    roomType: 61,
    kind: "ggl1" as const,
    serialFull: "owned",
  };
  let response: Record<string, unknown> = { code: 9, success: false, reason: "denied" },
    calls = 0;
  const invoke: LotteryUnaryMethod = function (...args) {
    calls++;
    assert.deepEqual(args[0], { operation: "reveal", payload: JSON.stringify(input) });
    const reply = args.length === 4 ? args[3] : args[2];
    reply(null, response);
  };
  const common = new CommonRpcProd({
    lottery: async (agent) => {
      assert.equal(agent, 7);
      return createLotteryTransport({ ScratchAction: invoke });
    },
  });
  await assert.rejects(common.scratch("reveal", input), {
    code: "SCRATCH_AUTHORITY_REJECTED",
    businessCode: 9,
    status: 503,
  });
  response = { code: 0, success: true, payload: "not-json" };
  await assert.rejects(common.scratch("reveal", input), { uncertain: true, status: 503 });
  for (const value of [null, [], 42, "not-an-object"]) {
    response = { code: 0, success: true, payload: JSON.stringify(value) };
    await assert.rejects(common.scratch("reveal", input), /Invalid scratch authority response/);
  }
  response = {
    code: 0,
    success: true,
    payload: JSON.stringify({ code: 0, serialFull: "owned", winAmount: "unvalidated" }),
  };
  const result = await common.scratch("reveal", input);
  assert.equal(result.winAmount, "unvalidated");
  assert.equal(calls, 7);
  assert.throws(() => common.debit(42, 100), { code: "WALLET_UNAVAILABLE" });
  assert.throws(() => common.credit(42, 100), { code: "WALLET_UNAVAILABLE" });
  await assert.rejects(common.persistScore(42, 100), { code: "WALLET_UNAVAILABLE" });
  assert.equal(calls, 7);
});
