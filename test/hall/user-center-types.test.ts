import assert from "node:assert/strict";
import test from "node:test";
import {
  userCenterQuery,
  userCenterResponse,
  userCenterProfileResponse,
} from "../../hall/src/user-center.ts";
import type { HallCenterRuntime } from "../../hall/src/user-center-types.ts";

test("authentication and account identity checks precede invalid query dates and any source access", async () => {
  let authorized = false,
    agent: unknown = 7,
    reads = 0,
    profiles = 0;
  const runtime: HallCenterRuntime = {
    env: "prod",
    gateway: {
      async authenticate() {
        return { success: authorized, userId: 42 };
      },
      async getLoginData() {
        profiles++;
        return { userId: 42, agentId: agent, currency: { symbol: "CNY" } };
      },
      async getUserCenter() {
        reads++;
        return { records: [] };
      },
    },
  };
  const params = { userId: 42, token: "valid", startTime: "invalid date" };
  assert.equal((await userCenterResponse(runtime, 28, params)).msgCode, 401);
  assert.equal(profiles, 0);
  authorized = true;
  agent = -1;
  assert.equal((await userCenterResponse(runtime, 28, params)).msgCode, 403);
  agent = 7;
  assert.equal((await userCenterResponse(runtime, 28, params)).msgCode, 400);
  assert.equal(reads, 0);
  assert.equal(runtime.historyQueries, undefined);
  assert.equal(runtime.userCenterProjection, undefined);
  assert.throws(() => userCenterQuery(28, { pageNum: 1000, pageSize: 100 }), { code: 400 });
});

test("source errors preserve explicit HTTP status while transport codes map to service unavailable", async () => {
  let sourceError = Object.assign(new Error("source offline"), { code: 14, status: 502 });
  const runtime: HallCenterRuntime = {
    env: "prod",
    gateway: {
      async authenticate() {
        return { success: true, userId: 42 };
      },
      async getLoginData() {
        return { userId: 42, agentId: 7, currency: { symbol: "CNY" } };
      },
      async getUserCenter() {
        throw sourceError;
      },
    },
  };
  const params = { userId: 42, token: "valid", startTime: 1000, endTime: 2000 };
  const explicit = await userCenterResponse(runtime, 28, params);
  assert.equal(explicit.msgCode, 502);
  assert.equal(explicit.errMsg, "source offline");
  assert.equal(explicit.data, null);
  sourceError = Object.assign(new Error("transport offline"), { code: 14, status: 0 });
  assert.equal((await userCenterResponse(runtime, 28, params)).msgCode, 503);
  assert.equal(runtime.historyQueries!.pending.size, 0);
  assert.equal(runtime.historyQueries!.owners!.size, 0);
  assert.equal(runtime.userCenterProjection, undefined);
  assert.equal((await userCenterProfileResponse(runtime, { ...params, uid: 43 })).msgCode, 403);
});
