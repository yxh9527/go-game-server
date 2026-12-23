import assert from "node:assert/strict";
import test from "node:test";
import { SlotsRpcProd } from "../../slots/src/rpc/prod";
import { SlotRpcError, type SlotBet, type SlotRecord } from "../../slots/src/rpc/types";
import { createDataCenterTransport } from "../../shared/rpc/utils/dataCenterGrpc";
import { createStorageTransport } from "../../shared/rpc/utils/gogameStorageGrpc";
import { createLotteryTransport } from "../../shared/rpc/utils/lotteryGrpc";

const identity = { userId: 21, agentId: 7, gameId: 48, currencyType: "PGC" };
const record: SlotRecord = {
  tid: "2133467651979083264",
  gid: 48,
  cc: "PGC",
  gtba: 1.25,
  gtwa: 0.6,
  gtwla: -0.65,
  bt: 1234,
  ge: [1, 2, 11],
  mgcc: 1,
  fscc: 0,
  bd: [{ tid: "2133467651979083264", bt: 1234, tba: 1.25, twla: -0.65, bl: 2.35, gd: { nst: 2 } }],
};
const paid: SlotBet = {
  ...identity,
  account: "user",
  roundId: record.tid,
  phase: "paid",
  debit: 125,
  payout: 60,
  reserve: 1000,
  refund: 0,
  complete: false,
  record,
};
const settle: SlotBet = {
  ...paid,
  phase: "settle",
  payout: 201,
  refund: 799,
  reserve: 0,
  complete: true,
  record: {
    ...record,
    gtwa: 2.61,
    gtwla: 1.36,
    fscc: 1,
    bd: [
      ...record.bd,
      { tid: "2133467651979083265", bt: 1235, tba: 0, twla: 2.01, bl: 4.36, gd: { nst: 1 } },
    ],
  },
};
const success = { code: 0, ret: true, currency: "2.35", currencyCent: "235" };

function unary<T>(handle: (request: T) => unknown) {
  return (
    request: T,
    _options: unknown,
    done: (error: Error | null, response?: unknown) => void,
  ) => {
    const response = handle(request);
    if (response instanceof Error) done(response);
    else done(null, response);
  };
}

type Handle = (operation: string, payload: Record<string, unknown>) => unknown;

function rpc(lottery: object, center: object = {}, handle?: Handle) {
  const storage = createStorageTransport({
    Call(
      request: { operation: string; payload: string },
      _metadata: unknown,
      _options: unknown,
      done: (error: Error | null, response?: { payload: string }) => void,
    ) {
      if (!handle) assert.fail("Unexpected storage call");
      const response = handle(request.operation, JSON.parse(request.payload));
      if (response instanceof Error) done(response);
      else done(null, { payload: JSON.stringify(response) });
    },
  });
  const data = createDataCenterTransport(center);
  const wallet = createLotteryTransport(lottery);
  return new SlotsRpcProd(
    async () => data,
    async (agent) => {
      assert.equal(agent, identity.agentId);
      return wallet;
    },
    async () => storage,
  );
}

test("slots authenticates the requested game and uses the verified profile's wallet", async () => {
  const service = rpc(
    {
      GetBalance: unary((request) => {
        assert.deepEqual(request, { userId: 21 });
        return success;
      }),
    },
    {
      Authenticate: unary(({ token, gameId }: { token: string; gameId: number }) => {
        assert.equal(gameId, 48);
        return token === "valid" ? { code: 0, success: true, userId: 21 } : { code: 7 };
      }),
      GetLoginData: unary((request) => {
        assert.deepEqual(request, { userId: 21 });
        return {
          code: 0,
          profile: { userId: 21, agentId: 7, currency: { symbol: "PGC" }, userName: "user" },
        };
      }),
    },
  );
  assert.deepEqual(await service.getUser("valid", 48), {
    ...identity,
    account: "user",
    cents: 235,
  });
  await assert.rejects(service.getUser("expired", 48), new SlotRpcError("INVALID_SESSION"));
  const mismatch = rpc(
    {},
    {
      Authenticate: unary(() => ({ code: 0, success: true, userId: 21 })),
      GetLoginData: unary(() => ({
        code: 0,
        profile: { userId: 22, agentId: 7, currency: { symbol: "PGC" }, userName: "user" },
      })),
    },
  );
  await assert.rejects(mismatch.getUser("valid", 48), /profile/);
});

const key = { ...identity, roundId: paid.roundId, phase: paid.phase };

test("slotHistory summary is scoped to the full window, independent of the requested list page", async () => {
  const query = { ...identity, from: 1000, to: 2000, page: 3, size: 1 };
  const summary = { count: 2, debit: 125, payout: 261, lastId: "2", lastTime: 1235 };
  const result = (response: object) =>
    rpc({}, {}, (operation, input) => {
      assert.equal(operation, "slotHistory");
      assert.deepEqual(input, { ...identity, from: 1000, to: 2000, summary: true });
      return response;
    }).summary(query);
  assert.deepEqual(await result({ ...identity, summary }), summary);
  await assert.rejects(result({ ...identity, userId: 50, summary }));
  await assert.rejects(result({ ...identity, summary: { ...summary, debit: 1.25 } }));
});

test("PG cash RPC preserves cents, original debit, reserve, refund and whole-round logs", async () => {
  const calls: Record<string, unknown>[] = [];
  const service = rpc({}, {}, (operation, { digest, ...request }) => {
    assert.equal(operation, "doSlotbet");
    calls.push(request);
    return {
      ...key,
      phase: request.phase,
      digest,
      status: "COMMITTED",
      code: 0,
      cents: request.phase === "paid" ? 235 : 436,
    };
  });
  assert.deepEqual(await service.doSlotbet(paid), { cents: 235 });
  assert.deepEqual(await service.doSlotbet(settle), { cents: 436 });
  await assert.rejects(service.doSlotbet({ ...paid, debit: 1.5 }), /transaction/);
  await assert.rejects(service.doSlotbet({ ...settle, complete: false }), /transaction/);
  assert.deepEqual(calls, [paid, settle]);
});

test("only a matching, definitively rejected paid bet with business code 8 permits regeneration", async () => {
  const result = (response: object, bet = paid) =>
    rpc({}, {}, (_, { digest }) =>
      response instanceof Error ? response : { ...key, phase: bet.phase, digest, ...response },
    ).doSlotbet(bet);
  const rejected = { status: "REJECTED", code: 8 };
  assert.equal(await result(rejected), false);
  await assert.rejects(result({ ...rejected, code: 9 }), new SlotRpcError("INSUFFICIENT_BALANCE"));
  await assert.rejects(result(rejected, settle));
  await assert.rejects(result({ ...rejected, agentId: 8 }));
  await assert.rejects(result({ ...rejected, digest: "another-attempt" }));
  await assert.rejects(result({ ...rejected, status: "PENDING" }));
  await assert.rejects(result({ ...rejected, cents: 235 }));
  await assert.rejects(result({ status: "COMMITTED", code: 0, cents: 23.5 }));
  await assert.rejects(result({ status: "COMMITTED", code: 0 }));
  await assert.rejects(
    result(Object.assign(new Error("gRPC resource exhausted"), { code: 8 })),
    /exhausted/,
  );
});

test("timeout confirmation is read-only and distinguishes absence, pending, rejection and commit", async () => {
  let writes = 0,
    receipt: Record<string, unknown> = {};
  const service = rpc({}, {}, (operation, request) => {
    if (operation === "doSlotbet") {
      writes++;
      receipt = { ...key, digest: request.digest, status: "COMMITTED", code: 0, cents: 235 };
      return Object.assign(new Error("deadline"), { code: 4 });
    }
    assert.equal(operation, "getSlotbet");
    assert.deepEqual(request, key);
    return receipt;
  });
  await assert.rejects(service.doSlotbet(paid), /deadline/);
  assert.deepEqual(await service.confirmSlotbet(JSON.parse(JSON.stringify(paid))), { cents: 235 });
  await assert.rejects(service.confirmSlotbet({ ...paid, payout: 61 }), /mismatch/);
  await assert.rejects(
    service.confirmSlotbet({ ...paid, record: { ...record, bt: 1235 } }),
    /mismatch/,
  );
  receipt = { ...key, digest: receipt.digest, status: "REJECTED", code: 8 };
  assert.equal(await service.confirmSlotbet(paid), false);
  receipt.code = 9;
  await assert.rejects(service.confirmSlotbet(paid), new SlotRpcError("INSUFFICIENT_BALANCE"));
  receipt.status = "PENDING";
  await assert.rejects(service.confirmSlotbet(paid));
  receipt = { ...key, status: "NOT_FOUND", phase: "settle" };
  await assert.rejects(service.confirmSlotbet(paid));
  receipt = { ...key, status: "NOT_FOUND" };
  assert.equal(await service.confirmSlotbet(paid), undefined);
  assert.equal(writes, 1);
});

test("slotHistory restricts completed records to the trusted owner, game, currency and time range", async () => {
  const query = { ...identity, from: 1200, to: 1300, page: 2, size: 10 };
  const result = (response: object) =>
    rpc({}, {}, (operation, request) => {
      assert.equal(operation, "slotHistory");
      assert.deepEqual(request, query);
      return response;
    }).history(query);
  const page = { ...identity, records: [settle.record] };
  assert.deepEqual(await result(page), page.records);
  for (const other of [{ agentId: 8 }, { userId: 22 }, { gameId: 49 }, { currencyType: "USD" }])
    await assert.rejects(result({ ...page, ...other }));
  await assert.rejects(result({ ...identity, records: [record] }));
  await assert.rejects(result({ ...identity, records: [{ ...settle.record, bt: 1400 }] }));
  await assert.rejects(result({ ...identity, records: [{ ...settle.record, cc: "USD" }] }));
  await assert.rejects(result({ ...identity, records: null }));
});
