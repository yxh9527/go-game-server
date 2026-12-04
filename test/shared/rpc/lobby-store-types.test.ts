import assert from "node:assert/strict";
import test from "node:test";
import { createDataCenterStore } from "../../../shared/rpc/implementations/prod/dataCenterStore.ts";
import { LobbyRpcProd } from "../../../shared/rpc/implementations/prod/lobbyRpcProd.ts";
import { rpcAccessFixture } from "../../fixtures/hot-rpc-access.mts";
import type {
  DataCenterStoreClient,
  DataCenterStore,
} from "../../../shared/rpc/types/data-center-store-types.ts";
import type {
  StorageMatchDocument,
  StorageMatchWork,
} from "../../../shared/rpc/types/storage-transport-types.ts";

function fixture() {
  const calls: { operation: string; payload: unknown }[] = [],
    response = { id: 9, extra: "provider-value" };
  const document: StorageMatchDocument = {
    row: { id: 9, state: 1 },
    state: { registrations: {}, outbox: [] },
  };
  let acquisitions = 0;
  const client: DataCenterStoreClient = {
    async call<T>(operation: string, payload: unknown = {}) {
      calls.push({ operation, payload });
      return response as T;
    },
    async withMatch<T>(id: unknown, work: StorageMatchWork<T>) {
      calls.push({ operation: "withMatch", payload: { id } });
      return work(document);
    },
  };
  const getClient = async () => {
    acquisitions++;
    return client;
  };
  return {
    calls,
    response,
    document,
    client,
    getClient,
    acquisitions: () => acquisitions,
    store: createDataCenterStore(getClient),
  };
}

test("every repository operation retains its original RPC name, payload normalization and provided result identity", async () => {
  const f = fixture(),
    row = { agent_id: 7, extra: { preserved: true } },
    patch = { state: 4 },
    schedule = { id: 3 },
    slot = { key: "3:today", startTime: 1000 };
  const lists = [
    "listRooms",
    "listFinanceGames",
    "listMatches",
    "listTickets",
    "listRates",
    "listAwards",
    "listBlinds",
    "listMatchPlayers",
    "listMatchRooms",
    "listSchedules",
  ] as const;
  for (const operation of lists) {
    assert.equal(await f.store[operation](), f.response);
    assert.deepEqual(f.calls.at(-1), { operation, payload: {} });
  }
  for (const operation of [
    "getMatch",
    "getAward",
    "deleteBlinds",
    "deleteMatch",
    "readMatch",
    "deleteTicket",
  ] as const) {
    assert.equal(await f.store[operation]("9"), f.response);
    assert.deepEqual(f.calls.at(-1), { operation, payload: { id: 9 } });
  }
  for (const operation of [
    "insertMatch",
    "insertTicket",
    "upsertRate",
    "insertAward",
    "insertBlinds",
  ] as const) {
    assert.equal(await f.store[operation](row), f.response);
    assert.deepEqual(f.calls.at(-1), { operation, payload: { row } });
    assert.equal((f.calls.at(-1)!.payload as { row: unknown }).row, row);
  }
  for (const operation of ["updateMatch", "updateTicket", "updateAward", "updateBlinds"] as const) {
    assert.equal(await f.store[operation]("9", patch), f.response);
    assert.deepEqual(f.calls.at(-1), { operation, payload: { id: 9, patch } });
    assert.equal((f.calls.at(-1)!.payload as { patch: unknown }).patch, patch);
  }
  const request = { agentId: 7, userIds: [42] };
  assert.equal(await f.store.issueTickets(request), f.response);
  assert.equal(f.calls.at(-1)!.payload, request);
  await f.store.countUnusedTickets("42");
  assert.deepEqual(f.calls.at(-1), { operation: "countUnusedTickets", payload: { userId: 42 } });
  await f.store.saveSchedule("not-a-number", row);
  assert.deepEqual(f.calls.at(-1), { operation: "saveSchedule", payload: { id: 0, row } });
  await f.store.ensureOccurrence(schedule, slot, row);
  assert.deepEqual(f.calls.at(-1), {
    operation: "ensureOccurrence",
    payload: { schedule, slot, row },
  });
  const value = { committed: true };
  assert.equal(
    await f.store.withMatch("9", (document) => {
      assert.equal(document, f.document);
      document.row.state = 4;
      return value;
    }),
    value,
  );
  assert.deepEqual(f.calls.at(-1), { operation: "withMatch", payload: { id: 9 } });
  assert.equal(f.document.row.state, 4);
  assert.equal(f.calls.length, 30);
  assert.equal(f.acquisitions(), 30);
});

test("every production lobby method forwards to its actual repository with the original arguments", async () => {
  const f = fixture(),
    lobby = new LobbyRpcProd();
  lobby.store = f.store;
  const listMethods = [
    "listRooms",
    "listFinanceGames",
    "listMatches",
    "listTickets",
    "listRates",
    "listAwards",
    "listBlinds",
    "listMatchPlayers",
    "listMatchRooms",
  ] as const;
  for (const method of listMethods) {
    assert.equal(await lobby[method](), f.response);
    assert.equal(f.calls.at(-1)!.operation, method);
  }
  for (const method of [
    "getMatch",
    "getAward",
    "deleteMatch",
    "deleteTicket",
    "deleteBlinds",
    "countUnusedTickets",
  ] as const) {
    assert.equal(await lobby[method]("9"), f.response);
    assert.equal(f.calls.at(-1)!.operation, method);
  }
  const row = { agent_id: 7 };
  for (const method of [
    "insertMatch",
    "insertTicket",
    "upsertRate",
    "insertAward",
    "insertBlinds",
  ] as const) {
    assert.equal(await lobby[method](row), f.response);
    assert.equal(f.calls.at(-1)!.operation, method);
  }
  for (const method of ["updateMatch", "updateTicket", "updateAward", "updateBlinds"] as const) {
    assert.equal(await lobby[method]("9", row), f.response);
    assert.equal(f.calls.at(-1)!.operation, method);
  }
  assert.equal(await lobby.issueTickets(row), f.response);
  assert.equal(f.calls.at(-1)!.payload, row);
  assert.equal(f.calls.length, 25);
});

test("real repository and lobby replacement preserve an in-flight callback and route subsequent requests to the supplied client", async () => {
  const hot = rpcAccessFixture(),
    f = fixture();
  let release!: () => void, notify!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      notify = resolve;
    });
  try {
    hot.write(0);
    const old: typeof import("../../../shared/rpc/implementations/prod/dataCenterStore.ts") =
      await hot.load("dataCenterStore.ts", 0);
    const oldLobby: typeof import("../../../shared/rpc/implementations/prod/lobbyRpcProd.ts") =
      await hot.load("lobbyRpcProd.ts", 0);
    const first = old.createDataCenterStore(f.getClient),
      lobby = new oldLobby.LobbyRpcProd();
    lobby.store = first;
    const answer = { saved: true };
    const pending = first.withMatch("9", async (document) => {
      assert.equal(document, f.document);
      notify();
      await gate;
      document.row.state = 4;
      return answer;
    });
    await started;
    hot.write(1);
    const next: typeof old = await hot.load("dataCenterStore.ts", 1),
      nextLobby: typeof oldLobby = await hot.load("lobbyRpcProd.ts", 1);
    assert.notEqual(old.createDataCenterStore, next.createDataCenterStore);
    assert.notEqual(oldLobby.LobbyRpcProd, nextLobby.LobbyRpcProd);
    const current: DataCenterStore = next.createDataCenterStore(f.getClient),
      newLobby = new nextLobby.LobbyRpcProd();
    newLobby.store = current;
    assert.equal(await lobby.getMatch("9"), f.response);
    assert.equal(await newLobby.getMatch("9"), f.response);
    assert.deepEqual(
      f.calls.map((call) => call.operation),
      ["withMatch", "getMatch", "getMatch"],
    );
    release();
    assert.equal(await pending, answer);
    assert.equal(f.document.row.state, 4);
    assert.equal(f.calls.filter((call) => call.operation === "withMatch").length, 1);
    assert.equal(lobby.store, first);
    assert.equal(newLobby.store, current);
  } finally {
    release?.();
    hot.close();
  }
});
