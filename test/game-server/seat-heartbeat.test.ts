import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { WebSocket } from "ws";
import { createRegistry } from "../../game-server/src/registry";
import { listenGameWebSockets } from "../../game-server/src/websocket-server";

test("native seat heartbeat closes only an unresponsive primary socket", { timeout: 10000 }, async (t) => {
  const registry = createRegistry();
  const closes: number[] = [];
  const server = listenGameWebSockets("127.0.0.1", 0, {
    onMessage(ws, raw) {
      const uid = Number(raw.toString());
      const gameId = uid === 4 ? "hundred" : uid === 5 ? "slots" : "holdem";
      registry.bind(ws, { userId: uid, agentId: 1, roomId: 100, gameId, inRoom: true,
        loginRole: uid === 3 ? "hundred" : "primary" });
      ws.send("bound");
    },
    onClose(ws) {
      closes.push(registry.session(ws)?.userId);
      registry.drop(ws);
    },
  });
  const clients: WebSocket[] = [];
  t.after(() => {
    for (const client of clients) client.terminate();
    server.close();
  });
  for (const kind of ["normal", "hundred", "slots"] as const) {
    const id = kind === "normal" ? "holdem" : kind;
    registry.setTable(100, { roomId: 100, gameId: id, kind,
      members: [1,2,3,4,5].map((uid) => ({uid})) }, 1, id);
  }
  for (let uid = 1; uid <= 6; uid++) {
    const client = new WebSocket("ws://127.0.0.1:" + server.port, { autoPong: uid === 1 });
    clients.push(client);
    await once(client, "open");
    const ack = once(client, "message");
    client.send(String(uid));
    await ack;
  }
  const pings = clients.map(() => 0);
  clients.forEach((client, i) => client.on("ping", () => { pings[i]++; }));
  const lost = once(clients[1], "close");
  for (const now of [1000, 3000, 5000, 7000]) {
    const received = once(clients[0], "ping");
    server.checkSeats(registry, now);
    await received;
    // The server sees the automatic pong before this subsequent ping.
    const acknowledged = once(clients[0], "pong");
    clients[0].ping();
    await acknowledged;
  }
  await lost;
  assert.deepEqual(pings, [4, 3, 0, 0, 0, 0]);
  assert.deepEqual(closes, [2]);
});
