import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { RpcAdapter } from "../../../shared/rpc/adapters/rpcAdapter";
import { env, loadEnv } from "../../../shared/rpc/env";

// Match RpcAdapter's createRequire path so instanceof survives tsx ESM/CJS dual loading.
const require = createRequire(import.meta.url);
const { BusRpcDev } = require("../../../cache/rpc/busRpcDev");
const { CommonRpcDev } = require("../../../cache/rpc/commonRpcDev");
const { GatewayRpcDev } = require("../../../cache/rpc/gatewayRpcDev");
const { LobbyRpcDev } = require("../../../cache/rpc/lobbyRpcDev");

const envKeys = ["GOGAME_ENV", "IS_DEV", "NODE_ENV"] as const;

function withConfigEnv(config: Parameters<typeof loadEnv>[0], work: () => void | Promise<void>) {
  const previous = {
    config: env.config,
    values: Object.fromEntries(envKeys.map((key) => [key, process.env[key]])),
  };
  for (const key of envKeys) delete process.env[key];
  loadEnv(config);
  const finish = () => {
    for (const key of envKeys) {
      const value = previous.values[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    loadEnv(previous.config);
  };
  try {
    const result = work();
    if (result && typeof (result as Promise<void>).then === "function")
      return (result as Promise<void>).finally(finish);
    finish();
    return result;
  } catch (error) {
    finish();
    throw error;
  }
}

test("RpcAdapter selects Dev implementations when env.isDev", () =>
  withConfigEnv({ env: "dev" }, () => {
    assert.equal(env.isDev, true);
    const rpc = new RpcAdapter();
    assert.equal(rpc.gateway instanceof GatewayRpcDev, true);
    assert.equal(rpc.common instanceof CommonRpcDev, true);
    assert.equal(rpc.lobby instanceof LobbyRpcDev, true);
    assert.equal(rpc.bus instanceof BusRpcDev, true);
    assert.equal(rpc.getService("gateway"), rpc.gateway);
  }));

test("dev common gold stays in memory", () =>
  withConfigEnv({ env: "dev" }, async () => {
    const rpc = new RpcAdapter();
    const auth = await rpc.gateway.authenticate("rpc-gold-t", 70001);
    assert.equal(auth.success, true);
    assert.equal(await rpc.common.getBalance(70001), 1000000);
    const paid = rpc.common.debit(70001, 200);
    assert.equal(paid.ok, true);
    assert.equal(await rpc.common.getBalance(70001), 999800);
    const denied = rpc.common.debit(70001, 99999999);
    assert.equal(denied.ok, false);
  }));

test("dev gateway rejects token bound to another user", () =>
  withConfigEnv({ env: "dev" }, async () => {
    const rpc = new RpcAdapter();
    const first = await rpc.gateway.authenticate("bound-token", 70002);
    assert.equal(first.success, true);
    const second = await rpc.gateway.authenticate("bound-token", 70003);
    assert.equal(second.success, false);
  }));

test("dev lobby seeds rooms without mysql", () =>
  withConfigEnv({ env: "dev" }, async () => {
    const rpc = new RpcAdapter();
    const rooms = await rpc.lobby.listRooms();
    assert.ok(rooms.some((row) => Number(row.room_type) === 19));
    assert.ok(rooms.some((row) => Number(row.room_type) === 58));
    assert.equal(await rpc.lobby.countUnusedTickets(1), 0);
  }));

test("dev bus publish reaches in-process subscriber", () =>
  withConfigEnv({ env: "dev" }, async () => {
    const rpc = new RpcAdapter();
    const got = [];
    rpc.bus.subscribe("match", (message) => got.push(message));
    await rpc.bus.publish("match", '{"event":"x","data":"{}"}');
    assert.equal(got.length, 1);
  }));
