import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createMemoryStore } from "../../cache/rpc/store.ts";
import { createMatchService } from "../../match/src/services/match.ts";
import { createTournaments } from "../../match/src/tournaments.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type { DevelopmentTournamentMemory } from "../../cache/match/store-types.ts";
import type {
  MatchPlayerGateway,
  MatchHistoryScope,
  MatchMainRuntime,
} from "../../match/src/tournament-service-types.ts";

async function fixture() {
  const now = Date.UTC(2026, 11, 3),
    store = createMemoryStore(),
    auth: { token: string; uid: number }[] = [];
  let moneyCalls = 0;
  const gateway: Omit<MatchPlayerGateway, "authenticate"> & {
    authenticate(token: string, uid: number): Promise<{ success: boolean; userId: number }>;
  } = {
    authenticate: async (token, uid) => {
      auth.push({ token, uid });
      return { success: true, userId: uid };
    },
    getLoginData: async (uid) => ({
      agentId: 7,
      userName: "player-" + uid,
      currency: { symbol: "CNY" },
    }),
    getUserCenter: async () => ({ matches: [], totalScore: 0 }),
  };
  const runtime: GameRuntime & { tournamentMemory?: DevelopmentTournamentMemory } = {
    env: "dev",
    hotVersion: "tournament-main-types",
    clock: () => now,
    store,
    config: {},
    bus: { publish: async () => {} },
    log: { error() {} },
    rpc: {
      gateway,
      common: {
        debit: async () => {
          moneyCalls++;
          throw Error("unexpected money request");
        },
        credit: async () => {
          moneyCalls++;
          throw Error("unexpected money request");
        },
      },
    },
  };
  const matches = await createMatchService(runtime);
  return {
    runtime,
    store,
    matches,
    gateway,
    auth,
    now,
    get moneyCalls() {
      return moneyCalls;
    },
  };
}

test("main service contracts reject unvalidated history and identity values before calling the gateway", async () => {
  const x = await fixture(),
    service = await createTournaments(x.runtime, x.matches);
  for (const input of [
    {},
    { userId: 0, token: "x" },
    { userId: 42 },
    { userId: "invalid", token: "x" },
  ])
    await assert.rejects(service.identify(input));
  assert.equal(x.auth.length, 0);
  let profiles = 0;
  x.gateway.getLoginData = async () => {
    profiles++;
    return { agentId: 7 };
  };
  for (const query of [
    null,
    undefined,
    { kind: "funds", startTime: 0, endTime: 1 },
    { kind: "matches", startTime: "0", endTime: 1 },
    { kind: "matches", startTime: 0, endTime: Infinity },
    { kind: "matches", startTime: 2, endTime: 1 },
    { kind: "matches", startTime: 0, endTime: 32 * 86400000 },
  ])
    await assert.rejects(service.history({ userId: 42, agentId: 7 }, query));
  assert.equal(profiles, 0);
  assert.equal(x.moneyCalls, 0);
  const verify = (runtime: MatchMainRuntime): void => {
    // @ts-expect-error Main storage returns concrete match rows, not bare IDs.
    runtime.store.listMatches = async () => [42];
    // @ts-expect-error Gateway profile fields remain raw until identification.
    const id: number = (null as unknown as Awaited<ReturnType<MatchPlayerGateway["getLoginData"]>>)
      .agentId;
    void id;
  };
  void verify;
});

test("real main-module replacement lets an accepted identity query finish with its original gateway and rejects later mismatched identities", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/tournaments.ts", import.meta.url)),
    ]),
    x = await fixture();
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  const avatar = { original: "image" };
  x.gateway.getLoginData = async () => {
    accepted();
    await gate;
    return { agentId: 7, userName: "original-player", avatar };
  };
  try {
    hot.write(0);
    const old: typeof import("../../match/src/tournaments.ts") = await hot.load(0, 0),
      first = await old.createTournaments(x.runtime, x.matches),
      pending = first.identify({ userId: "42", token: "original-token" });
    await started;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createTournaments, next.createTournaments);
    const current = await next.createTournaments(x.runtime, x.matches);
    release();
    assert.deepEqual(await pending, { userId: 42, agentId: 7, name: "original-player", avatar });
    assert.deepEqual(x.auth, [{ token: "original-token", uid: 42 }]);
    x.gateway.authenticate = async () => ({ success: true, userId: 99 });
    await assert.rejects(current.identify({ userId: 42, token: "mismatched" }));
    assert.equal(x.moneyCalls, 0);
  } finally {
    release();
    hot.close();
  }
});

test("development history reads original registrations with trusted scope, without creating participation or issuing money operations", async () => {
  const x = await fixture(),
    service = await createTournaments(x.runtime, x.matches);
  const row = await x.matches.create({
    agent_id: 7,
    state: 1,
    start_time: x.now + 60000,
    init_point: 100,
    min_player: 2,
    max_player: 9,
    register_gold: 0,
    service_gold: 0,
  });
  await service.register(row.id, { userId: 42, agentId: 7, name: "original player" });
  const memory = x.runtime.tournamentMemory!,
    docs = memory.docs,
    queues = memory.queue,
    registrations = structuredClone(docs.get(row.id)?.registrations);
  const query = {
    kind: "matches",
    startTime: x.now,
    endTime: x.now + 120000,
    userId: 99,
    agentId: 99,
    currency: "USD",
  };
  const own = await service.history({ userId: 42, agentId: 7 }, query);
  assert.equal(own.matches?.length, 1);
  assert.equal(own.matches?.[0].id, row.id);
  assert.equal(own.totalScore, 0);
  assert.deepEqual(await service.history({ userId: 99, agentId: 7 }, query), {
    matches: [],
    totalScore: 0,
  });
  assert.deepEqual(await service.history({ userId: 42, agentId: 8 }, query), {
    matches: [],
    totalScore: 0,
  });
  const single = await service.history(
    { userId: 42, agentId: 7 },
    { ...query, kind: "match", roomId: row.id },
  );
  assert.equal(single.match?.id, row.id);
  assert.equal(x.runtime.tournamentMemory, memory);
  assert.equal(memory.docs, docs);
  assert.deepEqual(docs.get(row.id)?.registrations, registrations);
  assert.equal(docs.size, 1);
  assert.equal(x.moneyCalls, 0);
  void queues;
  assert.equal(query.userId, 99);
  assert.equal(query.currency, "USD");
});

test("production history queries across real main replacement use the original gateway result and never read local matches", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/tournaments.ts", import.meta.url)),
    ]),
    x = await fixture();
  x.runtime.env = "prod";
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  const queries: MatchHistoryScope[] = [],
    result = { matches: [], totalScore: 7, paged: true };
  x.gateway.getLoginData = async () => ({ agentId: 7, currency: { symbol: "EUR" } });
  x.gateway.getUserCenter = async (query) => {
    queries.push(query);
    accepted();
    await gate;
    return result;
  };
  x.store.listMatches = async () =>
    assert.fail("production history must not enumerate local matches");
  try {
    hot.write(0);
    const old: typeof import("../../match/src/tournaments.ts") = await hot.load(0, 0),
      first = await old.createTournaments(x.runtime, x.matches);
    const query = {
        kind: "matches",
        startTime: 100,
        endTime: 200,
        userId: 99,
        agentId: 99,
        currency: "USD",
        cursor: "original-cursor",
      },
      pending = first.history({ userId: 42, agentId: 7 }, query);
    await started;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createTournaments, next.createTournaments);
    await next.createTournaments(x.runtime, x.matches);
    release();
    assert.equal(await pending, result);
    assert.deepEqual(queries, [{ ...query, userId: 42, agentId: 7, currency: "EUR" }]);
    assert.equal(x.moneyCalls, 0);
    assert.equal(x.runtime.tournamentMemory, undefined);
  } finally {
    release();
    hot.close();
  }
});
