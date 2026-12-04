import test from "node:test";
import assert from "node:assert/strict";
import type { ServiceConfig } from "../../shared/types.ts";
import { loadServiceConfig } from "../../shared/rpc/env.ts";
import { resolveLotteryAddress } from "../../shared/rpc/utils/lotteryGrpc.ts";
import { validateProductionFinance, productionFinanceConfig } from "../../shared/finance-policy.ts";

test("service configuration names native endpoints while opaque extensions and unvalidated controls remain unknown", () => {
  const config: ServiceConfig = {
    env: "prod",
    server_ip: "127.0.0.1",
    server_port: 11041,
    client_web_port: 4000,
    client_web_workers: "auto",
    data_center: "127.0.0.1:50051",
    dataCenter: "127.0.0.1:50052",
    data_center_token: "isolated",
    data_center_timeout_ms: "3000",
    lottery: { agents: { 7: "one" }, nodes: { one: "127.0.0.1:50053" } },
    lottery_timeout_ms: 3000,
    customPlugin: { enabled: true },
    admin_token: "isolated-admin",
    admin_agents: [{ agent_id: 7, token: "isolated-agent" }],
    tournament_scheduler: false,
  };
  const address: string | undefined = config.data_center,
    port: number | undefined = config.client_web_port;
  assert.equal(address, "127.0.0.1:50051");
  assert.equal(port, 4000);
  assert.equal(resolveLotteryAddress(config.lottery, 7), "127.0.0.1:50053");
  const verify = () => {
    // @ts-expect-error Extension nodes require their actual consumer's contract.
    config.customPlugin.enabled;
    // @ts-expect-error Worker counts are checked by the original worker startup path.
    const workers: number = config.client_web_workers;
    void workers;
    // @ts-expect-error Raw manager credentials are interpreted by the existing authorization parser.
    config.admin_agents.map((agent) => agent.agent_id);
    // @ts-expect-error An internal gRPC address is a string, not an arbitrary nested object.
    config.data_center = { address: "local" };
    // @ts-expect-error Published listen ports retain their numeric settings contract.
    config.server_port = "11041";
  };
  void verify;
});

test("service snapshots preserve unknown controls and agent endpoint ownership without new normalization or fallback", () => {
  const source = {
    env: "prod",
    server_port: 11041,
    client_web_workers: "2",
    data_center_timeout_ms: "7000",
    lottery: {
      agents: { 7: "primary", 8: "secondary" },
      nodes: { primary: "127.0.0.1:50051", secondary: "127.0.0.1:50052" },
    },
    customPlugin: { mode: "original", values: [0, false, null] },
    tournament_scheduler: "disabled",
    finance: productionFinanceConfig({ banker_net: false }),
  };
  const encoded = JSON.stringify(source),
    config = loadServiceConfig("game-server", {
      argv: [],
      environment: { GOGAME_SERVICE_CONFIG: encoded },
    });
  assert.deepEqual(config, source);
  assert.equal(config.client_web_workers, "2");
  assert.equal(config.data_center_timeout_ms, "7000");
  assert.equal(config.tournament_scheduler, "disabled");
  assert.equal(resolveLotteryAddress(config.lottery, 7), "127.0.0.1:50051");
  assert.equal(resolveLotteryAddress(config.lottery, 8), "127.0.0.1:50052");
  assert.throws(() => resolveLotteryAddress(config.lottery, 9), /not configured/);
  validateProductionFinance(config);
  assert.equal(JSON.stringify(config), encoded);
  const again = loadServiceConfig("game-server", {
    argv: [],
    environment: { GOGAME_SERVICE_CONFIG: encoded },
  });
  assert.notEqual(config, again);
  assert.notEqual(config.customPlugin, again.customPlugin);
  (config.customPlugin as { values: unknown[] }).values.push("local edit");
  assert.deepEqual((again.customPlugin as { values: unknown[] }).values, [0, false, null]);
});
