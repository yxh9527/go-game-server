import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { hotSource } from "../fixtures/hot-source";
import { createMemoryStore } from "../../cache/rpc/store";
import { createDevTournamentStore } from "../../cache/match/store";
import { createMatchDispatch } from "../../match/src/match-release";
import { createMatchBusiness } from "../../match/src/business";
import type { MatchOrchestrationRepository } from "../../match/src/types";
import type { GameRuntime } from "../../shared/types";

function matchReleases(t: TestContext, load: (id: string) => Promise<unknown>) {
  const previous = globalThis.hotSource;
  const { source, publish } = hotSource(load);
  globalThis.hotSource = (entry) => {
    assert.equal(entry, "match/src/business.ts");
    return source;
  };
  t.after(() => { globalThis.hotSource = previous; });
  return publish;
}

test("an unbound competition keeps the release admitted before its first repository read", async (t) => {
  const at = Date.UTC(2026, 11, 5);
  const runtime: GameRuntime = { env: "prod", clock: () => at, store: createMemoryStore(), bus: { publish: async () => {} } };
  const repo = createDevTournamentStore(runtime) as unknown as MatchOrchestrationRepository;
  const body = { agent_id: 200, init_point: 100, state: 1, start_time: at + 60_000 };
  const first = await (await createMatchBusiness(runtime, repo)).matches.create(body);
  const publish = matchReleases(t, async () => ({ createMatchBusiness }));
  const resume = Promise.withResolvers<void>();
  const dispatch = await createMatchDispatch(runtime, {
    ...repo,
    async readMatch(id) {
      await resume.promise;
      return repo.readMatch(id);
    },
  });
  const pending = dispatch.tournaments.inspect(first.id);
  try {
    await publish("v2");
  } finally {
    resume.resolve();
  }
  assert.equal((await pending).state.matchRelease, "base");
  const second = await dispatch.matches.create(body);
  assert.equal((await dispatch.tournaments.inspect(second.id)).state.matchRelease, "v2");
});

test("overlapping competitions keep their own registration, refunds, finish delivery and cleanup across rollback and selector recovery", async (t) => {
  const store = createMemoryStore(), calls: string[] = [], errors: unknown[] = [];
  const at = Date.UTC(2026, 11, 5), agentId = 200;
  let refundAvailable = false, deliver = false, cleaned = false, awardValue = 0;
  let pauseFinish = false;
  const finishingCleanup = Promise.withResolvers<void>(), releaseCleanup = Promise.withResolvers<void>();
  t.after(() => releaseCleanup.resolve());
  const runtime: GameRuntime = {
    env: "prod", config: { tournament_scheduler: false }, store,
    clock: () => at,
    bus: { publish: async () => {} }, log: { error(...args) { errors.push(args); } },
    matchPayments: {
      charge: async (p) => ({ key: p.key, paidGold: p.gold, paidService: p.service, currency: p.currency }),
      refund: async (p) => {
        if (!refundAvailable) throw Error("refund unavailable");
        calls.push("refund:" + p.key);
        return { key: p.key, refunded: p.total, currency: p.currency };
      },
      award: async (p) => {
        awardValue += p.amount;
        return { key: p.key, amount: p.amount, currency: p.currency };
      },
    },
    tournamentTables: {
      awards: async () => { if (!deliver) throw Error("delivery unavailable"); return { acknowledged: true }; },
      cleanup: async () => ({ released: cleaned }),
    },
  };
  const repo = createDevTournamentStore(runtime) as unknown as MatchOrchestrationRepository;
  const publish = matchReleases(t, async (id) => {
    if (id !== "v2") throw Error("release unavailable");
    return { async createMatchBusiness(...args: Parameters<typeof createMatchBusiness>) {
      const graph = await createMatchBusiness(...args), original = graph.tournaments;
      return { ...graph, tournaments: { ...original,
        register: (id, user, pay) => original.register(id, { ...user, name: "v2:" + user.name }, pay),
        async tickOne(row, work) {
          calls.push("tick:" + row.id);
          await original.tickOne(row, work);
          if (pauseFinish && Number(row.state) === 3) {
            finishingCleanup.resolve();
            await releaseCleanup.promise;
          }
        },
        async adminView(doc) {
          const view = await original.adminView(doc);
          return { ...view, admin: { ...view.admin, serverNow: at + 1 } };
        },
      } };
    } };
  });
  const dispatch = await createMatchDispatch(runtime, repo);
  const create = () => dispatch.matches.create({ agent_id: agentId, init_point: 100, state: 1,
    register_gold: 10, register_type: 0, start_time: at + 60000, currency: "CNY" });
  const user = (userId: number) => ({ agentId, userId, name: "player" });
  const first = await create();
  await publish("v2");
  const second = await create();
  await dispatch.tournaments.register(first.id, user(7));
  await dispatch.tournaments.register(second.id, user(8));
  assert.equal((await dispatch.tournaments.inspect(first.id)).state.registrations[7].name, "player");
  await publish("base");
  // A new coordinator has no live handler references and must recover the persisted ID.
  const { tournaments } = await createMatchDispatch(runtime, repo);
  await tournaments.register(second.id, user(9));
  assert.equal((await tournaments.inspect(second.id)).state.registrations[9].name, "v2:player");
  const matches = await tournaments.listAdmin(agentId);
  assert.equal(matches.find((m) => m.id === second.id)?.admin.serverNow, at + 1);
  assert.equal(matches.find((m) => m.id === first.id)?.admin.serverNow, at);
  await tournaments.cancel(second.id);
  const refund = (await tournaments.inspect(second.id)).state.registrations[8];
  assert.equal(refund.status, "refund_pending");
  refundAvailable = true;
  await tournaments.tick();
  assert.ok(calls.includes("tick:" + second.id), "terminal refund retry ran on the previous release");
  assert.equal(calls.filter((call) => call === "refund:" + refund.plan.key).length, 1);
  assert.equal((await tournaments.inspect(second.id)).state.registrations[8].status, "refunded");
  assert.equal((await tournaments.listAdmin(agentId)).find((m) => m.id === second.id)?.admin.serverNow, at);

  await publish("v2");
  const finished = await create();
  await tournaments.register(finished.id, user(11));
  await tournaments.register(finished.id, user(12));
  await repo.withMatch(finished.id, ({ row, state }) => {
    row.state = 3;
    row.award_json = JSON.stringify([{ rank: 1, items: [{ kind: "money", amount: 6, currency: "CNY" }] }]);
    Object.assign(state.registrations[11], { status: "winner", rank: 1 });
    Object.assign(state.registrations[12], { status: "eliminated", rank: 2 });
  });
  await repo.withMatch(finished.id, ({ state }) => { state.matchRelease = "unavailable"; });
  const unavailable = (await createMatchDispatch(runtime, repo)).tournaments;
  await assert.rejects(unavailable.awards(finished.id), /release unavailable/);
  assert.equal(awardValue, 0, "lost release must not pay under the current implementation");
  await repo.withMatch(finished.id, ({ state }) => { state.matchRelease = "v2"; });
  await publish("base");
  const restored = (await createMatchDispatch(runtime, repo)).tournaments;
  await restored.tick();
  assert.equal(awardValue, 6);
  assert.ok(errors.some((args) => Array.isArray(args) && args.some((e) => e instanceof Error && e.message === "delivery unavailable")));
  deliver = true;
  await restored.tick();
  assert.equal((await restored.inspect(finished.id)).state.awardsNotified, true);
  assert.notEqual((await restored.inspect(finished.id)).state.tablesReleased, true);
  cleaned = true;
  pauseFinish = true;
  const finishing = restored.tick();
  await Promise.race([
    finishingCleanup.promise,
    finishing.then(() => assert.fail("expected v2 to finish this tournament")),
  ]);
  try {
    assert.equal((await restored.inspect(finished.id)).state.matchRelease, "v2",
      "a terminal SQL row cannot switch while its original worker is still finishing");
    assert.equal((await restored.listAdmin(agentId)).find((m) => m.id === finished.id)?.admin.serverNow, at + 1);
  } finally {
    pauseFinish = false;
    releaseCleanup.resolve();
  }
  await finishing;
  assert.equal(calls.filter((s) => s === "tick:" + finished.id).length, 3);
  assert.equal((await restored.inspect(finished.id)).state.tablesReleased, true);
  await restored.tick();
  assert.equal(calls.filter((s) => s === "tick:" + finished.id).length, 3, "only a fully settled competition crosses the boundary");
  assert.equal(awardValue, 6);
});
