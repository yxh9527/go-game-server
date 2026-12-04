import test from "node:test";
import assert from "node:assert/strict";
import { initializeHandlerRouting } from "../../shared/game-server-routing";
import type { HandlerRoutingRuntime } from "../../shared/game-server-routing-types";
import type { GameRuntime, GameServerNode } from "../../shared/types";

test("routing initialization preserves the owner cache and topology fence while duplicate agent/game/mode rooms remain rejected", async () => {
  const pins = new Map<number, GameServerNode>(),
    runtime: HandlerRoutingRuntime = {
      config: {},
      hundredAgentOwners: pins,
      registry: { tables: new Map() },
    };
  const first = initializeHandlerRouting(runtime as unknown as GameRuntime),
    owner = await first.hundredOwner(7);
  assert.equal(await first.hundredOwner(7), owner);
  const second = initializeHandlerRouting(runtime as unknown as GameRuntime);
  assert.equal(runtime.hundredAgentOwners, pins);
  assert.equal(await second.hundredOwner(7), owner);
  const fresh = await second.hundredOwner(7, true);
  assert.notEqual(fresh, owner);
  assert.equal(pins.get(7), fresh);
  const pending = first.hundredOwner(7, true),
    replacement = new Map<number, GameServerNode>();
  runtime.hundredAgentOwners = replacement;
  const refreshed = await pending;
  assert.equal(replacement.get(7), refreshed);
  assert.equal(
    pins.get(7),
    fresh,
    "the old call reads the current owner field after awaiting discovery",
  );
  const tables = new Map([
    ["one", { kind: "hundred" as const, agentId: 7, roomType: 62, playMode: 0 }],
    ["other-agent", { kind: "hundred" as const, agentId: 8, roomType: 62, playMode: 1 }],
  ]);
  runtime.registry.tables = tables;
  initializeHandlerRouting(runtime as unknown as GameRuntime);
  tables.set("duplicate", { kind: "hundred", agentId: 7, roomType: 62, playMode: 1 });
  assert.throws(
    () => initializeHandlerRouting(runtime as unknown as GameRuntime),
    /同代理同百人玩法/,
  );
  tables.delete("duplicate");
  runtime.config = {
    game_server_instance_id: "one",
    game_servers: [
      { id: "one", slot: 0, address: "127.0.0.1:1000" },
      { id: "two", slot: 1, address: "127.0.0.1:1001" },
    ],
  };
  initializeHandlerRouting(runtime as unknown as GameRuntime);
  const signature = runtime.gameServerTopology,
    node = runtime.gameServerNode;
  runtime.config.game_servers![1].address = "127.0.0.1:1002";
  assert.throws(() => initializeHandlerRouting(runtime as unknown as GameRuntime), /Cannot change/);
  assert.equal(runtime.gameServerTopology, signature);
  assert.equal(runtime.gameServerNode, node);
  assert.equal(runtime.hundredAgentOwners, replacement);
  const verify = () => {
    // @ts-expect-error Owner records retain concrete node metadata.
    replacement.set(7, { id: "incomplete" });
    // @ts-expect-error The internal route identity is numeric.
    first.hundredOwner("7");
  };
  void verify;
});
