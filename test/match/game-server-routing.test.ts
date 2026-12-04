import type { GameRuntime } from "../../shared/types.ts";
import assert from "node:assert/strict";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { createTournamentTables } from "../../match/src/tables.ts";
import { verifyControl } from "../../shared/tournament-control.ts";
import { selectGameServer } from "../../shared/game-server-routing.ts";

test("every control request for one competition is signed and routed to its fixed game-server owner", async (t) => {
  const servers = [],
    nodes = [],
    seen = [[], []],
    secret = "tournament-route-secret";
  for (let slot = 0; slot < 2; slot++) {
    const http = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<any>((resolve: (value?: any) => void) => http.once("listening", resolve));
    const node = {
      id: `gs-${slot}`,
      slot,
      address: `127.0.0.1:${(http.address() as import("node:net").AddressInfo).port}`,
      public_ws_url: `ws://127.0.0.1:${11141 + slot}`,
    };
    nodes.push(node);
    servers.push(http);
    http.on("connection", (socket) =>
      socket.on("message", (raw) => {
        const payload = verifyControl(secret, JSON.parse(raw.toString()));
        seen[slot].push(payload);
        socket.send(JSON.stringify({ code: 200, data: { status: "ok", instance: node.id } }));
      }),
    );
  }
  t.after(async () =>
    Promise.all(
      servers.map(
        (server) =>
          new Promise<any>((resolve: (value?: any) => void) => {
            for (const client of server.clients) client.terminate();
            server.close(resolve);
          }),
      ),
    ),
  );
  const runtime: GameRuntime = {
    env: "prod",
    hotVersion: "route-test",
    config: { match_control_secret: secret, game_servers: nodes },
    store: {
      async listBlinds() {
        return [];
      },
    },
  };
  const service = await createTournamentTables(runtime);
  const row = { id: 921, agent_id: 17 };
  const owner = selectGameServer(runtime.config, `tournament:${row.agent_id}:${row.id}`);
  assert.deepEqual(await service.status(row), { status: "ok", instance: owner.id });
  assert.deepEqual(await service.pause(row, { paused: true }), {
    status: "ok",
    instance: owner.id,
  });
  assert.equal(seen[owner.slot].length, 2);
  assert.deepEqual(
    seen[owner.slot].map((item) => item.matchId),
    [row.id, row.id],
  );
  assert.equal(seen[1 - owner.slot].length, 0);
});
