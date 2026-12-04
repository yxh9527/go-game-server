import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createMatchService } from "../../match/src/services/match.ts";
import type {
  MatchInput,
  MatchPreparedTemplate,
  MatchServiceRow,
  MatchTemplateRuntime,
  MatchTemplateStore,
} from "../../match/src/services/match-types.ts";

function fixture() {
  const rows = new Map<number, MatchServiceRow>(),
    publications: { channel: string; payload: string }[] = [],
    inserts: MatchInput[] = [],
    updates: MatchInput[] = [];
  let nextId = 1;
  const store: MatchTemplateStore = {
    listMatches: async () => [...rows.values()],
    getMatch: async (id) => rows.get(Number(id)) || null,
    getAward: async () => null,
    async insertMatch(row) {
      inserts.push(row);
      const saved = { ...row, id: nextId++ };
      rows.set(saved.id, saved);
      return saved;
    },
    async updateMatch(id, patch) {
      updates.push(patch);
      const old = rows.get(Number(id));
      if (!old) return null;
      const saved = { ...old, ...patch };
      rows.set(saved.id, saved);
      return saved;
    },
  };
  const runtime: MatchTemplateRuntime & { env: "prod" } = {
    env: "prod",
    hotVersion: "match-service-types",
    clock: () => Date.UTC(2026, 11, 3),
    store,
    bus: {
      publish: async (channel, payload) => {
        publications.push({ channel, payload });
      },
    },
  };
  const spec = {
    agent_id: 7,
    init_point: "100",
    min_player: "2",
    max_player: "9",
    register_gold: "100",
    service_gold: "10",
    start_time: Date.UTC(2027, 0, 1),
  };
  return { rows, store, runtime, publications, inserts, updates, spec };
}

test("template preparation types retain numeric validations, original raw display values and the finite configuration whitelist", async () => {
  const x = fixture(),
    service = await createMatchService(x.runtime),
    currency = { symbol: "provider-owned" },
    display = { text: "unparsed" };
  const input = {
    ...x.spec,
    currency,
    championship_name: display,
    game_type: "19",
    room_type: "101",
    force_show_card: false,
    state: "0",
    secret: "excluded",
    award_json: [{ rank: 1, items: [{ kind: "money", currency: "CNY", amount: "50" }] }],
  };
  const prepared = await service.prepare(input);
  const amount: number = prepared.register_gold;
  assert.equal(amount, 100);
  assert.equal(prepared.init_point, 100);
  assert.equal(prepared.agent_id, 7);
  assert.equal(prepared.refund_service_fee, 1);
  assert.equal(prepared.currency, currency);
  assert.equal(prepared.championship_name, display);
  assert.equal(prepared.game_type, "19");
  assert.equal(prepared.state, "0");
  assert.equal(prepared.force_show_card, false);
  assert.equal(prepared.secret, undefined);
  assert.equal(prepared.id, undefined);
  assert.equal(typeof prepared.award_json, "string");
  assert.ok(Array.isArray(input.award_json));
  assert.equal(input.init_point, "100");
  assert.equal(x.inserts.length, 0);
  const verify = (row: MatchPreparedTemplate): void => {
    // @ts-expect-error Validated entry fees use actual numbers.
    row.register_gold = "100";
    // @ts-expect-error Defaulting a currency does not validate arbitrary display values.
    const code: string = row.currency;
    void code;
  };
  void verify;
});

test("invalid fees, chip limits and initial states fail before store writes or publications", async () => {
  const x = fixture(),
    service = await createMatchService(x.runtime);
  for (const patch of [
    { agent_id: 0 },
    { register_gold: -1 },
    { service_gold: 1.5 },
    { init_point: 0 },
    { min_player: 1 },
    { max_player: 5001 },
    { rebuy_time: 101 },
    { init_point: Number.MAX_SAFE_INTEGER },
    { register_ticket: 1, ticket_id: 0 },
    { game_type: 24 },
    { award_json: [{ rank: 1, items: [{ kind: "money", currency: "CNY", amount: -1 }] }] },
    { state: 2 },
    { state: 1, start_time: Date.UTC(2025, 0, 1) },
  ])
    await assert.rejects(service.create({ ...x.spec, ...patch }));
  assert.equal(x.inserts.length, 0);
  assert.equal(x.updates.length, 0);
  assert.equal(x.publications.length, 0);
});

test("real service replacement completes the original hanging insert once and retains stored row identity and event publication", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/services/match.ts", import.meta.url)),
    ]),
    x = fixture();
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  const originalInsert = x.store.insertMatch;
  let attempts = 0;
  x.store.insertMatch = async (row) => {
    attempts++;
    accepted();
    await gate;
    return originalInsert(row);
  };
  try {
    hot.write(0);
    const old: typeof import("../../match/src/services/match.ts") = await hot.load(0, 0),
      service = await old.createMatchService(x.runtime),
      pending = service.create({ ...x.spec, state: 1 });
    await started;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createMatchService, next.createMatchService);
    const current = await next.createMatchService(x.runtime);
    release();
    const created = await pending;
    assert.equal(attempts, 1);
    assert.equal(x.inserts.length, 1);
    assert.equal(await current.get(created.id), created);
    assert.equal(await service.get(created.id), created);
    assert.equal(x.publications.length, 1);
    assert.equal(x.publications[0].channel, "match");
    const envelope = JSON.parse(x.publications[0].payload);
    assert.equal(envelope.event, "match_upsert");
    assert.deepEqual(JSON.parse(envelope.data), created);
    await current.update(created.id, { championship_name: "updated" });
    assert.equal(x.inserts.length, 1);
    assert.equal((await service.get(created.id)).championship_name, "updated");
    assert.equal(x.publications.length, 2);
  } finally {
    release();
    hot.close();
  }
});

test("running template updates preserve locked economic fields and reject cross-agent or terminal mutations", async () => {
  const x = fixture(),
    service = await createMatchService(x.runtime),
    created = await service.create({ ...x.spec, state: 1 });
  x.rows.set(created.id, { ...created, state: 2 });
  const saved = await service.update(created.id, {
    agent_id: 7,
    championship_name: "running-name",
    consults: "updated",
    register_gold: 999,
    init_point: 999,
  });
  assert.ok(saved);
  assert.equal(saved.register_gold, 100);
  assert.equal(saved.init_point, 100);
  assert.equal(saved.championship_name, "running-name");
  assert.deepEqual(Object.keys(x.updates[0]).sort(), [
    "championship_name",
    "consults",
    "update_time",
  ]);
  await assert.rejects(service.update(created.id, { agent_id: 8, championship_name: "foreign" }));
  assert.equal(x.updates.length, 1);
  x.rows.set(created.id, { ...saved, state: 3 });
  await assert.rejects(service.update(created.id, { championship_name: "finished" }));
  assert.equal(x.updates.length, 1);
  const other = await service.create({ ...x.spec, state: 0 });
  await assert.rejects(service.changeState(other.id, "1"));
  assert.equal(x.updates.length, 1, "state transitions retain original numeric switch semantics");
  await service.changeState(other.id, 1);
  assert.equal(x.updates.length, 2);
  assert.equal(JSON.parse(x.publications.at(-1)!.payload).event, "match_state");
});
