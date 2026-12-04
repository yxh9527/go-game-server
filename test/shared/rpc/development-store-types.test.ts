import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryStore } from "../../../cache/rpc/store.ts";
import { LobbyRpcDev } from "../../../cache/rpc/lobbyRpcDev.ts";
import { seedRooms } from "../../../cache/rpc/seed.ts";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { fileURLToPath } from "node:url";

test("development configuration reads return detached JSON copies and preserve update identity, ordering and missing rows", async () => {
  const store = createMemoryStore(),
    lobby = new LobbyRpcDev();
  lobby.store = store;
  const created = await lobby.insertMatch({ state: 0, sort_index: 20, details: { list: [1, 2] } });
  const id = created.id;
  created.details = { changed: true };
  const saved = (await lobby.getMatch(id))!;
  assert.deepEqual(saved.details, { list: [1, 2] });
  (saved.details as { list: number[] }).list[0] = 99;
  assert.deepEqual((await store.getMatch(id))!.details, { list: [1, 2] });
  const updated = (await lobby.updateMatch(String(id), {
    id: 999,
    state: 0,
    sort_index: 30,
    extra: "preserved",
  }))!;
  assert.equal(updated.id, id);
  assert.equal(updated.extra, "preserved");
  const next = await lobby.insertMatch({ state: 0, sort_index: 30 });
  assert.ok(next.id > id);
  const list = (await lobby.listMatches()).filter((row) => row.id === id || row.id === next.id);
  assert.equal(list[0].id, next.id);
  assert.equal(list[1].id, id);
  for (const update of [
    store.updateMatch,
    store.updateTicket,
    store.updateAward,
    store.updateBlinds,
  ])
    assert.equal(await update(-999, { name: "missing" }), null);
  assert.equal(await store.getMatch(-999), null);
  assert.equal(await store.getAward(-999), null);
  assert.deepEqual(await store.listMatchPlayers(), []);
  assert.deepEqual(await store.listMatchRooms(), []);
});

test("development ticket issuance deducts stock once across concurrent retries, rejects conflicts and allows the original replay after retirement", async () => {
  const store = createMemoryStore(),
    ticket = await store.insertTicket({ name: "isolated ticket", remain: 10, num: 10 });
  const request = { requestId: "isolated-issuance", id: ticket.id, userId: 42, count: 2 };
  const receipts = await Promise.all(Array.from({ length: 8 }, () => store.issueTickets(request)));
  assert.equal(receipts.filter((receipt) => !receipt.replayed).length, 1);
  assert.equal(receipts.filter((receipt) => receipt.replayed).length, 7);
  assert.equal((await store.listTickets()).find((row) => row.id === ticket.id)!.remain, 8);
  assert.equal(await store.countUnusedTickets("42"), 2);
  assert.equal(await store.countUnusedTickets(43), 0);
  await assert.rejects(store.issueTickets({ ...request, count: 3 }), { status: 409 });
  await assert.rejects(
    store.issueTickets({ count: 2, userId: 42, id: ticket.id, requestId: "isolated-issuance" }),
    { status: 409 },
  );
  request.count = 3;
  await assert.rejects(store.issueTickets(request), { status: 409 });
  request.count = 2;
  const retired = await store.deleteTicket(String(ticket.id));
  assert.equal(retired.disabled, true);
  assert.equal((await store.issueTickets(request)).replayed, true);
  await assert.rejects(store.issueTickets({ ...request, requestId: "after-retirement" }), {
    status: 409,
  });
  assert.equal((await store.listTickets()).find((row) => row.id === ticket.id)!.remain, 8);
  assert.equal(await store.countUnusedTickets(42), 2);
  await assert.rejects(store.deleteTicket(-999), { status: 404 });
});

test("failed development issuance leaves its request available, draft and blind guards preserve referenced configuration", async () => {
  const store = createMemoryStore(),
    ticket = await store.insertTicket({ remain: 1, num: 1 });
  const request = { requestId: "retry-after-stock", id: ticket.id, userId: 42, count: 2 };
  await assert.rejects(store.issueTickets(request), { status: 409 });
  assert.equal(await store.countUnusedTickets(42), 0);
  await store.updateTicket(ticket.id, { remain: 3 });
  assert.equal((await store.issueTickets(request)).replayed, false);
  assert.equal((await store.listTickets()).find((row) => row.id === ticket.id)!.remain, 1);
  assert.equal(await store.countUnusedTickets(42), 2);
  const blind = await store.insertBlinds({ name: "isolated blind", data: "[]" }),
    match = await store.insertMatch({ state: 1, blinds_id: blind.id });
  await assert.rejects(store.deleteBlinds(blind.id), { status: 409 });
  await assert.rejects(store.deleteMatch(match.id), { status: 409 });
  await store.updateMatch(match.id, { state: 0 });
  assert.equal((await store.deleteMatch(match.id))!.id, match.id);
  assert.equal((await store.deleteBlinds(blind.id))!.id, blind.id);
  assert.equal(await store.deleteBlinds(blind.id), null);
  const rate = await store.upsertRate({ currency: "ISOLATED", rate: "12.34", name: "original" });
  const changed = await store.upsertRate({
    currency: "ISOLATED",
    rate: "15",
    update_time: 123,
    name: "ignored",
  });
  assert.equal(changed.id, rate.id);
  assert.equal(changed.name, "original");
  assert.equal(changed.rate, "15");
  assert.equal(changed.update_time, 123);
});

test("replacing actual seed and development lobby modules preserves an explicitly retained original repository and sold ticket state", async () => {
  const hot = historyFixture(
    ["cache/rpc/seed.ts", "cache/rpc/store.ts", "cache/rpc/lobbyRpcDev.ts"].map((file) =>
      fileURLToPath(new URL("../../../" + file, import.meta.url)),
    ),
  );
  try {
    hot.write(0);
    const old: typeof import("../../../cache/rpc/lobbyRpcDev.ts") = await hot.load(
      "lobbyRpcDev.ts",
      0,
    );
    const first = new old.LobbyRpcDev(),
      store = first.store;
    // The original memory map keys by config ID; VIP seed rows share an ID.
    const rooms = await store.listRooms();
    assert.equal(rooms.length, new Set(seedRooms().map((row) => row.id)).size);
    for (const room of rooms) {
      const payload = JSON.parse(room.payload) as { roomType: number; gameRoomConfigId: number };
      assert.equal(payload.roomType, room.room_type);
      assert.equal(payload.gameRoomConfigId, room.game_room_config_id);
    }
    const ticket = await first.insertTicket({ remain: 5 }),
      request = { requestId: "retained-store", id: ticket.id, userId: 42, count: 2 };
    await first.issueTickets(request);
    hot.write(1);
    const next: typeof old = await hot.load("lobbyRpcDev.ts", 1);
    assert.notEqual(old.LobbyRpcDev, next.LobbyRpcDev);
    const current = new next.LobbyRpcDev();
    current.store = store;
    assert.equal(current.store, first.store);
    assert.equal((await current.issueTickets(request)).replayed, true);
    assert.equal(await current.countUnusedTickets(42), 2);
    assert.equal((await first.listTickets()).find((row) => row.id === ticket.id)!.remain, 3);
    assert.deepEqual(await current.listRooms(), rooms);
  } finally {
    hot.close();
  }
});
