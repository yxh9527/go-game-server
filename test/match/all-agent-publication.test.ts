import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../../match/src/create-app";
import { createMatchService } from "../../match/src/services/match";
import { createMemoryStore } from "../../cache/rpc/store";
import { createMatchStore } from "../../hall/src/store";
import { createRoomStore } from "../../hall/src/store";
import { createApp as createHallApp } from "../../hall/src/create-app";
import type { GameRuntime } from "../../shared/types";
import { tournamentStore } from "../../shared/rpc/tournaments";
import { createDataCenterStore } from "../../shared/rpc/implementations/prod/dataCenterStore";
import { LobbyRpcProd } from "../../shared/rpc/implementations/prod/lobbyRpcProd";

test("all-agent publication is platform-only, idempotent and retains independent agent matches", async (t) => {
  const store = createMemoryStore(),
    hall = createMatchStore();
  const runtime: GameRuntime = {
    env: "dev",
    store,
    log: { error() {} },
    config: {
      tournament_scheduler: false,
      admin_token: "platform-test",
      admin_agents: [{ agent_id: 11, token: "agent-test" }],
    },
    bus: { publish: async (_channel, payload) => hall.applyEnvelope(payload) },
  };
  const server = http.createServer(await createApp(runtime));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    clearInterval(runtime.tournamentIdempotency.timer);
  });
  const spec = {
    championship_name: "全代理赛",
    start_time: Date.now() + 3600000,
    init_point: 10000,
    min_player: 2,
    max_player: 100,
    state: 0,
    small_blind: 10,
    big_blind: 20,
  };
  async function publish(token: string, requestId: string, agents = [11, 22], match = spec) {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/v1/management/publications/all-agents`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Admin-Token": token },
        body: JSON.stringify({ requestId, agents, match }),
      },
    );
    return { status: response.status, body: await response.json() };
  }
  const key = "publication-test-00001";
  assert.equal((await publish("agent-test", key)).status, 403);
  assert.equal((await publish("invalid", key)).status, 403);
  const first = await publish("platform-test", key);
  assert.equal(first.status, 200);
  assert.equal(first.body.data.total, 2);
  const ids = first.body.data.results.map((item: { matchId: number }) => item.matchId);
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(
    first.body.data.results.map((item: { agentId: number }) => item.agentId),
    [11, 22],
  );
  assert.equal(hall.getMatch(ids[0])!.agent_id, 11);
  assert.equal(hall.getMatch(ids[1])!.agent_id, 22);
  assert.equal(hall.getMatch(ids[0])!.state, 1);
  const gateway = {
    authenticate: async (_token: unknown, userId: number) => ({ success: true, userId }),
    getLoginData: async (userId: number) => ({ agentId: userId }),
  };
  const hallServer = http.createServer(
    await createHallApp({
      env: "prod",
      config: {},
      log: { error() {} },
      gateway,
      matchStore: hall,
      roomStore: createRoomStore(),
      rpc: {
        gateway,
        lobby: {
          listFinanceGames: async () => [],
          listAwards: async () => [],
          listBlinds: async () => [],
        },
      },
    } as unknown as GameRuntime),
  );
  await new Promise<void>((resolve) => hallServer.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    hallServer.closeAllConnections();
    hallServer.close();
  });
  for (const [index, agent] of [11, 22].entries()) {
    const response = await fetch(
      `http://127.0.0.1:${(hallServer.address() as AddressInfo).port}/api/internal/v1/do?op=35&userId=${agent}&token=fixture`,
    );
    const list = await response.json();
    assert.equal(list.msgCode, 200);
    assert.deepEqual(
      list.data.map((row: { id: number }) => row.id),
      [ids[index]],
    );
  }
  const retry = await publish("platform-test", key, [11, 22, 33]);
  assert.deepEqual(
    retry.body.data.results.map((item: { matchId: number }) => item.matchId),
    ids,
  );
  assert.equal(
    (await publish("platform-test", key, [11, 22], { ...spec, championship_name: "changed" }))
      .status,
    409,
  );
  await tournamentStore(runtime).withMatch(ids[0], (doc) => {
    doc.row.state = 2;
    doc.state.seq = 5;
    doc.state.gameServerInstanceId = "original-owner";
    doc.state.clock = { currentBlindLv: 3, bigBlind: 80 };
  });
  await publish("platform-test", key);
  assert.equal(hall.getMatch(ids[0])!.game_server_instance_id, "original-owner");
  assert.deepEqual(hall.getMatch(ids[0])!.tournament_clock, { currentBlindLv: 3, bigBlind: 80 });
  await store.updateMatch(ids[0], { championship_name: "代理 11 修改" });
  assert.equal((await store.getMatch(ids[1]))!.championship_name, "全代理赛");
});

test("publication retry republishes committed matches after a broadcast outage", async () => {
  const store = createMemoryStore();
  let offline = true;
  const service = await createMatchService({
    env: "dev",
    store,
    bus: {
      publish: async () => {
        if (offline) throw Error("offline");
      },
    },
  } as GameRuntime);
  const spec = { start_time: Date.now() + 3600000, init_point: 100, min_player: 2 };
  const first = await service.publishAll(spec, "publication-outage-01", [1, 2]);
  assert.ok(first.results.every((row) => !row.synchronized));
  offline = false;
  const retry = await service.publishAll(spec, "publication-outage-01", [1, 2]);
  assert.ok(retry.results.every((row) => row.synchronized));
  assert.deepEqual(
    retry.results.map((row) => row.matchId),
    first.results.map((row) => row.matchId),
  );
});

test("production Match sends batch publication through the lobby adapter to data-center", async () => {
  const requestId = "publication-prod-0001";
  const calls: { operation: string; payload: unknown }[] = [];
  const lobby = new LobbyRpcProd();
  lobby.store = createDataCenterStore(async () => ({
    async call<T>(operation: string, payload: unknown) {
      calls.push({ operation, payload });
      return [{ id: 41, agent_id: 7 }, { id: 42, agent_id: 8 }] as T;
    },
    async withMatch() {
      throw new Error("unexpected match transaction");
    },
  }));
  const service = await createMatchService({
    env: "prod",
    store: lobby,
    bus: { publish: async () => {} },
  } as GameRuntime);

  const result = await service.publishAll(
    { start_time: Date.now() + 3600000, init_point: 100, min_player: 2 },
    requestId,
    [7, 8],
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.operation, "publishMatches");
  const payload = calls[0]!.payload as {
    requestId: string;
    agents: number[];
    row: { state: number };
  };
  assert.equal(payload.requestId, requestId);
  assert.deepEqual(payload.agents, [7, 8]);
  assert.equal(payload.row.state, 1);
  assert.deepEqual(result.results.map((row) => row.matchId), [41, 42]);
});
