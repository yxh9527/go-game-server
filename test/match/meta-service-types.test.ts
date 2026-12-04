import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createMemoryStore } from "../../cache/rpc/store.ts";
import { createMetaService } from "../../match/src/services/meta.ts";
import type {
  MatchMetaRuntime,
  MatchTicketIssue,
  MatchTicketFields,
} from "../../match/src/services/meta-types.ts";

function fixture() {
  const store = createMemoryStore(),
    events: string[] = [],
    schedules = new Map<unknown, { payload?: unknown }>();
  const runtime: MatchMetaRuntime & { env: "dev" } = {
    env: "dev",
    hotVersion: "meta-service-types",
    store,
    tournamentMemory: { schedules },
    rpc: { gateway: { getLoginData: async () => ({ agentId: 7 }) } },
    bus: {
      publish: async (channel, message) => {
        assert.equal(channel, "match");
        events.push(message);
      },
    },
  };
  return { store, runtime, events, schedules };
}

test("metadata contracts retain numeric ticket fields and leave unnormalized currency and issuance results unknown", async () => {
  const verify = (ticket: MatchTicketFields, issue: MatchTicketIssue): void => {
    // @ts-expect-error Issued ticket counts have numeric values.
    issue.count = "2";
    // @ts-expect-error Validated inventory projections are numeric.
    ticket.remain = "8";
    // @ts-expect-error A regex comparison does not normalize the original currency value.
    const currency: string = ticket.currency;
    void currency;
  };
  void verify;
  const x = fixture(),
    service = await createMetaService(x.runtime);
  const input = {
    name: "  issued ticket  ",
    price: "10",
    num: "10",
    match_id: "0",
    currency: "CNY",
  };
  const ticket = await service.createTicket(input);
  assert.equal(ticket.name, "issued ticket");
  assert.equal(ticket.num, 10);
  assert.equal(ticket.remain, 10);
  assert.equal(input.num, "10");
  await assert.rejects(service.updateTicket(ticket.id, { remain: 11 }));
  await assert.rejects(service.updateTicket(ticket.id, { num: -1 }));
  assert.equal((await x.store.listTickets()).find((row) => row.id === ticket.id)?.remain, 10);
});

test("real metadata replacement completes an accepted issuance once and reuses original inventory and request ownership", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/services/meta.ts", import.meta.url)),
    ]),
    x = fixture();
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  x.runtime.rpc!.gateway!.getLoginData = async () => {
    accepted();
    await gate;
    return { agentId: 7 };
  };
  try {
    hot.write(0);
    const old: typeof import("../../match/src/services/meta.ts") = await hot.load(0, 0),
      first = await old.createMetaService(x.runtime);
    const ticket = await first.createTicket({
        name: "original ticket",
        num: 10,
        price: 100,
        currency: "CNY",
      }),
      request = { userId: 42, count: 2, requestId: "original:issuance" };
    const pending = first.issueTickets(ticket.id, request, { agentId: 7 });
    await started;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createMetaService, next.createMetaService);
    const current = await next.createMetaService(x.runtime);
    release();
    assert.equal(((await pending) as { issued: number }).issued, 2);
    assert.equal(
      ((await current.issueTickets(ticket.id, request, { agentId: 7 })) as { replayed: boolean })
        .replayed,
      true,
    );
    assert.equal((await x.store.listTickets()).find((row) => row.id === ticket.id)?.remain, 8);
    await assert.rejects(current.issueTickets(ticket.id, { ...request, count: 3 }, { agentId: 7 }));
    await assert.rejects(
      current.issueTickets(
        ticket.id,
        { ...request, requestId: "foreign:issuance" },
        { agentId: 8 },
      ),
    );
    await current.deleteTicket(ticket.id);
    assert.equal(
      ((await first.issueTickets(ticket.id, request, { agentId: 7 })) as { replayed: boolean })
        .replayed,
      true,
    );
    await assert.rejects(
      current.issueTickets(ticket.id, { ...request, requestId: "new:issuance" }, { agentId: 7 }),
    );
    assert.equal((await x.store.listTickets()).find((row) => row.id === ticket.id)?.remain, 8);
  } finally {
    release();
    hot.close();
  }
});

test("real metadata replacement preserves a stored blind template after publication failure and publishes only the next explicit update", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/services/meta.ts", import.meta.url)),
    ]),
    x = fixture();
  const failure = Error("original publish failure");
  let attempts = 0;
  x.runtime.bus!.publish = async () => {
    attempts++;
    throw failure;
  };
  try {
    hot.write(0);
    const old: typeof import("../../match/src/services/meta.ts") = await hot.load(0, 0),
      first = await old.createMetaService(x.runtime);
    const name = "original new template",
      levels = [{ type: 1, min: 10, max: 20, bet: 0, interval: 60 }];
    await assert.rejects(first.createBlinds({ name, data: levels }), (error) => error === failure);
    const stored = (await x.store.listBlinds()).find((row) => row.name === name);
    assert.ok(stored);
    assert.equal(attempts, 1);
    hot.write(1);
    const next: typeof old = await hot.load(0, 1),
      current = await next.createMetaService(x.runtime);
    assert.notEqual(old.createMetaService, next.createMetaService);
    assert.ok((await current.listBlinds()).some((row) => row.id === stored.id));
    assert.equal(attempts, 1);
    x.runtime.bus!.publish = async (_channel, message) => {
      x.events.push(message);
    };
    const updated = await current.updateBlinds(stored.id, { name: "renamed" });
    assert.equal(updated?.data, stored.data);
    assert.equal(x.events.length, 1);
    const envelope = JSON.parse(x.events[0]);
    assert.equal(envelope.event, "match_metadata");
    assert.deepEqual(JSON.parse(envelope.data), { kind: "blinds", row: updated });
    assert.equal(levels[0].interval, 60);
  } finally {
    hot.close();
  }
});

test("metadata validation preserves rate precision and protects blind templates referenced by schedules or matches", async () => {
  const x = fixture(),
    service = await createMetaService(x.runtime),
    rate = "123.45678901";
  const saved = await service.upsertRate({ currency: "CNY", rate });
  assert.equal(saved.rate, rate);
  for (const invalid of ["0", "-1", "1.123456789", "NaN"])
    await assert.rejects(service.upsertRate({ currency: "CNY", rate: invalid }));
  await assert.rejects(
    service.createAward({
      name: "bad award",
      detail: [{ rank: 1, items: [{ kind: "money", currency: "CNY", amount: -1 }] }],
    }),
  );
  const blind = await service.createBlinds({
      name: "referenced template",
      data: [{ type: 1, min: 10, max: 20, interval: 60 }],
    }),
    baseline = x.events.length;
  x.schedules.set(9, { payload: JSON.stringify({ blinds_id: blind.id }) });
  await assert.rejects(service.deleteBlinds(blind.id));
  assert.equal(x.events.length, baseline);
  x.schedules.clear();
  const match = await x.store.insertMatch({ state: 0, blinds_id: blind.id });
  await assert.rejects(service.deleteBlinds(blind.id));
  assert.equal(x.events.length, baseline);
  await x.store.deleteMatch(match.id);
  await assert.rejects(service.deleteBlinds(String(blind.id)));
  assert.equal(x.events.length, baseline);
  const removed = await service.deleteBlinds(blind.id);
  assert.equal(removed.deleted, true);
  assert.equal(x.events.length, baseline + 1);
  await assert.rejects(service.deleteBlinds(blind.id));
  const noBus = await createMetaService({ ...x.runtime, bus: undefined });
  assert.equal(
    (
      await noBus.createBlinds({
        name: "optional bus",
        data: [{ type: 1, min: 5, max: 10, interval: 30 }],
      })
    ).name,
    "optional bus",
  );
});
