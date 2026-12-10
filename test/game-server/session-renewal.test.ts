import assert from "node:assert/strict";
import test from "node:test";
import type { PlayerSession } from "../../shared/types";
import {
  createSessionRenewal,
  rememberSessionAuthToken,
  sessionAuthToken,
} from "../../game-server/src/core/session-renewal";

function fixture(now: number) {
  const sessions = new Map<object, PlayerSession>(),
    batches: { script: string; keyCount: number; args: (string | number)[] }[] = [],
    expiries: { key: string; seconds: number }[] = [],
    warnings: unknown[][] = [];
  const runtime = {
    registry: { sessions },
    bus: {
      redis: {
        async get() {
          return null;
        },
        async set() {
          return "OK";
        },
        async eval(script: string, keyCount: number, ...args: (string | number)[]) {
          batches.push({ script, keyCount, args });
          return [keyCount, 0, 0];
        },
        async expire(key: string, seconds: number) {
          expiries.push({ key, seconds });
          return 1;
        },
      },
    },
    log: { warn: (...values: unknown[]) => warnings.push(values), error() {} },
  } as any;
  return {
    runtime,
    sessions,
    batches,
    expiries,
    warnings,
    renewer: createSessionRenewal(runtime, () => now),
    setNow(value: number) {
      now = value;
    },
  };
}

test("player cache renewal batches unique active room accounts from seat and hundred sessions every three minutes", async () => {
  const f = fixture(1_800_000_000_000),
    seated = { userId: 42, agentId: 7, currency: "CNY", authenticated: true, inRoom: true },
    duplicateHundredSocket = {
      userId: 42,
      agentId: 7,
      currency: "CNY",
      authenticated: true,
      inRoom: false,
      hundredInRoom: true,
    },
    hundredViewer = {
      userId: 43,
      agentId: 7,
      currency: "USD",
      authenticated: true,
      inRoom: false,
      hundredInRoom: true,
    },
    outsideRoom = { userId: 44, agentId: 7, currency: "CNY", authenticated: true, inRoom: false },
    bot = { userId: 90000001, agentId: 7, currency: "CNY", authenticated: true, inRoom: true },
    stale = { userId: 45, agentId: 7, currency: "CNY", authenticated: false, inRoom: true };
  for (const [index, session] of [
    seated,
    duplicateHundredSocket,
    hundredViewer,
    outsideRoom,
    bot,
    stale,
  ].entries())
    f.sessions.set({ index }, session);

  await f.renewer.tick();
  assert.equal(f.batches.length, 1);
  assert.equal(f.batches[0].keyCount, 2);
  assert.deepEqual(f.batches[0].args, ["player_42", "player_43", 42, 7, "CNY", 43, 7, "USD", 1200]);
  assert.match(f.batches[0].script, /HGET', key, 'agent_id'/);
  assert.match(f.batches[0].script, /EXPIRE', key/);

  await f.renewer.tick();
  assert.equal(f.batches.length, 1, "the same three-minute window is renewed only once");
  f.setNow(1_800_000_000_000 + 3 * 60 * 1000);
  await f.renewer.tick();
  assert.equal(f.batches.length, 2);
});

test("active link tokens are stored outside serialized session fields and renewed every ten minutes", async () => {
  const f = fixture(1_800_000_000_000),
    session = { userId: 42, agentId: 7, authenticated: true, inRoom: false };
  rememberSessionAuthToken(session, "SESSION@test-token");
  f.sessions.set({}, session);

  await f.renewer.tick();
  assert.equal(session[sessionAuthToken], "SESSION@test-token");
  assert.equal(JSON.stringify(session).includes("test-token"), false);
  assert.deepEqual(f.expiries, [{ key: "SESSION@test-token", seconds: 1200 }]);

  f.setNow(1_800_000_000_000 + 9 * 60 * 1000);
  await f.renewer.tick();
  assert.equal(f.expiries.length, 1);
  f.setNow(1_800_000_000_000 + 10 * 60 * 1000);
  await f.renewer.tick();
  assert.deepEqual(f.expiries, [
    { key: "SESSION@test-token", seconds: 1200 },
    { key: "SESSION@test-token", seconds: 1200 },
  ]);
});

test("player cache renewal splits large rooms into bounded Redis batches", async () => {
  const f = fixture(1_800_000_000_000);
  for (let userId = 1; userId <= 501; userId++)
    f.sessions.set({}, { userId, agentId: 7, currency: "CNY", authenticated: true, inRoom: true });

  await f.renewer.tick();
  assert.deepEqual(
    f.batches.map((batch) => batch.keyCount),
    [500, 1],
  );
  assert.equal(f.batches[0].args.at(-1), 1200);
  assert.equal(f.batches[1].args.at(-1), 1200);
});
