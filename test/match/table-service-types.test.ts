import assert from "node:assert/strict";
import test from "node:test";
import { createTournamentTables } from "../../match/src/tables.ts";
import { WebSocketServer } from "ws";
import { verifyControl } from "../../shared/tournament-control.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type { TournamentTableRow } from "../../match/src/table-service-types.ts";

async function fixture(t: { after(callback: () => unknown): unknown }) {
  const calls: { address: string; secret: string; payload: Record<string, unknown> }[] = [],
    servers = [
      new WebSocketServer({ port: 0, host: "127.0.0.1" }),
      new WebSocketServer({ port: 0, host: "127.0.0.1" }),
    ];
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.once("listening", resolve))),
  );
  t.after(() =>
    Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            for (const client of server.clients) client.terminate();
            server.close(() => resolve());
          }),
      ),
    ),
  );
  const addresses = servers.map(
      (server) => "127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port,
    ),
    address = addresses[0]!;
  servers.forEach((server, index) =>
    server.on("connection", (socket) =>
      socket.on("message", (raw) => {
        const payload = verifyControl<Record<string, unknown>>(
          "isolated-secret",
          JSON.parse(String(raw)),
        );
        calls.push({ address: addresses[index]!, secret: "isolated-secret", payload });
        socket.send(
          JSON.stringify({
            code: 200,
            data:
              payload.action === "start"
                ? {
                    tables: [
                      { room_id: 81000009, room_index: 1, gameServerId: "node-a", players: [] },
                    ],
                  }
                : { action: payload.action },
          }),
        );
      }),
    ),
  );
  const row: TournamentTableRow = {
    id: 9,
    agent_id: 7,
    blinds_id: 4,
    small_blind: 5,
    big_blind: 10,
    increase_bind_time: 60,
    init_point: 100,
    force_show_card: 1,
    currency: "CNY",
    championship_name: "captured",
    start_time: 1800000000000,
    rebuy_time: 2,
    delay_register_level: 3,
    delay_register_time: 90,
  };
  const runtime: GameRuntime = {
    env: "prod",
    hotVersion: "table-service-test",
    config: {
      match_control_secret: "isolated-secret",
      game_servers: [
        { id: "node-a", slot: 0, address },
        { id: "node-b", slot: 1, address: addresses[1] },
      ],
    },
    store: {
      async listBlinds() {
        return [
          { id: 4, data: JSON.stringify([{ type: 1, min: 5, max: 10, bet: 0, interval: 60 }]) },
        ];
      },
    },
  };
  return { calls, row, runtime, address, addresses };
}

test("pinned tournament routing keeps original game-server owner and normalized blind plan for every signed operation", async (t) => {
  const f = await fixture(t),
    service = await createTournamentTables(f.runtime);
  const created = await service.start(f.row, [
    { userId: 42, name: "player", avatar: "avatar", points: 100 },
  ]);
  assert.equal(created!.gameServerId, "node-a");
  assert.equal(created!.processId, undefined);
  assert.equal(f.calls[0].address, f.address);
  assert.equal(f.calls[0].secret, "isolated-secret");
  assert.deepEqual((f.calls[0].payload.config as { levels: unknown }).levels, [
    { type: 1, min: 5, max: 10, bet: 0, interval: 60 },
  ]);
  await service.status(f.row);
  await service.pause(f.row, { paused: true, pauseVersion: 1 });
  await service.advance(f.row, { revision: 1 });
  await service.awards(f.row, [{ uid: 42, rank: 1 }]);
  await service.cleanup(f.row);
  await service.invalidate(f.row);
  assert.deepEqual(
    f.calls.slice(1).map((call) => call.payload.action),
    ["status", "pause", "advance", "awards", "cleanup", "invalidate"],
  );
  assert.ok(
    f.calls.every(
      (call) =>
        call.address === f.address && call.payload.agentId === 7 && call.payload.matchId === 9,
    ),
  );
  const explicit = await service.status(f.row, "node-b");
  assert.deepEqual(explicit, { action: "status" });
  assert.equal(f.calls.at(-1)!.address, f.addresses[1]);
});

test("invalid blind plans retain the original client error conversion and missing configured stores fail as before", async (t) => {
  const f = await fixture(t),
    service = await createTournamentTables(f.runtime);
  f.runtime.store!.listBlinds = async () => [{ id: 4, data: '[{"type":9}]' }];
  await assert.rejects(service.blindPlan(f.row), { status: 400 });
  const absent: GameRuntime = {
    env: "dev",
    hotVersion: "missing-directory",
    config: { tournament_scheduler: false },
  };
  const local = await createTournamentTables(absent);
  await assert.rejects(
    local.blindPlan({
      ...f.row,
      blinds_id: 4,
      small_blind: 10,
      big_blind: 20,
      increase_bind_time: 60,
    }),
  );
});
