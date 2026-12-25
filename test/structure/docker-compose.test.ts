import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { buildDockerTools } from "../../scripts/build-docker-tools";
import type * as ProductionExporter from "../../docker/export-production";
import type { Pm2Environment } from "../../docker/deployment-types";
import yaml from "js-yaml";

const root = fileURLToPath(new URL("../../", import.meta.url));
const compose: any = yaml.load(fs.readFileSync(path.join(root, "compose.yaml"), "utf8"));

test("image tools export a production package without overwriting an existing deployment", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gogame-compose-export-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tools = path.join(directory, "tools");
  const require = createRequire(import.meta.url);

  for (const format of ["jsc", "js"] as const) {
    const appFormat = format === "jsc" ? "js" : "jsc";
    await t.test(`${format} tools export a ${appFormat} app`, async () => {
      await buildDockerTools(format, tools);
      assert.deepEqual(fs.readdirSync(tools).sort(), [
        `export-production.${format}`,
        `healthcheck.${format}`,
        `validate-deployment.${format}`,
      ]);
      const { exportProduction }: typeof ProductionExporter = require(
        path.join(tools, `export-production.${format}`),
      );
      const source = path.join(directory, `image-${format}`);
      const destination = path.join(directory, `mounted-${format}`);
      fs.mkdirSync(source);
      fs.mkdirSync(destination);
      fs.writeFileSync(
        path.join(source, "build-manifest.json"),
        JSON.stringify({
          generator: "gogame-build-prod",
          serverFormat: "commonjs-async-factory",
          includesStatic: false,
        }),
      );
      for (const name of [
        "logServer",
        "logs",
        "hall/src",
        "match",
        "game-server",
        "slots",
        "shared",
        "node_modules",
      ]) {
        fs.mkdirSync(path.join(source, name), { recursive: true });
      }
      const boot = `hall/src/boot.${appFormat}`;
      const payload =
        appFormat === "js" ? Buffer.from('"use strict";') : Buffer.from([0x70, 0x61, 0x00, 0x80]);
      fs.writeFileSync(path.join(source, boot), payload);
      fs.writeFileSync(path.join(source, "shared/preserve.txt"), "shared");
      fs.writeFileSync(path.join(source, "ecosystem.config.cjs"), "module.exports={apps:[]};");
      await exportProduction(source, destination);
      assert.equal(
        fs.existsSync(path.join(destination, "node_modules")),
        false,
        "host export must not replace Linux image dependencies",
      );
      assert.deepEqual(fs.readFileSync(path.join(destination, boot)), payload);
      assert.equal(fs.existsSync(path.join(destination, "logs")), false);
      assert.equal(fs.existsSync(path.join(destination, "static")), false);
      assert.equal(
        fs.readFileSync(path.join(destination, "shared/preserve.txt"), "utf8"),
        "shared",
      );
      const config = path.join(destination, "ecosystem.config.cjs");
      fs.writeFileSync(config, "preserve-live-config");
      await assert.rejects(exportProduction(source, destination), /must be empty/);
      assert.equal(fs.readFileSync(config, "utf8"), "preserve-live-config");
    });
  }
});

test("Compose publishes four independent game-server instances with the shared backends", () => {
  assert.deepEqual(Object.keys(compose.services).sort(), [
    "game-server-1",
    "game-server-2",
    "game-server-3",
    "game-server-4",
    "hall",
    "logServer",
    "match",
    "slots",
  ]);
  const ports = {
    hall: ["0.0.0.0:11042:11042"],
    match: ["0.0.0.0:10040:11040"],
    slots: undefined,
    "game-server-1": ["0.0.0.0:11041:11041", "0.0.0.0:11045:11045"],
    "game-server-2": ["0.0.0.0:11142:11041", "0.0.0.0:11046:11045"],
    "game-server-3": ["0.0.0.0:11143:11041", "0.0.0.0:11047:11045"],
    "game-server-4": ["0.0.0.0:11144:11041", "0.0.0.0:11048:11045"],
  };
  for (const [service, published] of Object.entries(ports)) {
    const app = compose.services[service];
    assert.deepEqual(app.ports, published);
    assert.deepEqual(app.command, ["start", "ecosystem.config.cjs", "--only", `gogame-${service}`]);
    assert.equal(app.environment.GOGAME_DOCKER, "1");
    assert.equal(app.environment.IS_DEV, "0");
    assert.equal(app.init, true);
    assert.equal(app.stop_grace_period, "25s");
    assert.deepEqual(app.healthcheck.test, [
      "CMD",
      "/usr/local/bin/gogame-tool",
      "healthcheck",
      service.startsWith("game-server-") ? "game-server" : service,
    ]);
    assert.equal(app.image, compose.services.hall.image);
    const targets = app.volumes.map((volume) => volume.target).sort();
    assert.deepEqual(
      targets,
      [
        "/Server/ecosystem.config.cjs",
        ...(service === "slots" ? [] : ["/Server/game-server", "/Server/hall"]),
        "/Server/logServer",
        ...(service === "slots" ? [] : ["/Server/match"]),
        "/Server/shared",
        ...(service === "slots" ? ["/Server/slots"] : []),
        ...(service === "hall" ? ["/Server/static"] : []),
      ],
      "host mounts must not hide image dependencies",
    );
    for (const volume of app.volumes) {
      if (volume.target === "/Server/static") assert.equal(volume.source, "/opt/gogame/static");
      else assert.ok(volume.source.startsWith("/opt/gogame/production/"));
      assert.equal(volume.read_only, true);
      assert.equal(
        volume.bind.create_host_path,
        false,
        "missing config must fail instead of creating an empty directory",
      );
    }
  }
  const collector = compose.services.logServer;
  assert.deepEqual(collector.command, [
    "start",
    "ecosystem.config.cjs",
    "--only",
    "gogame-logServer",
  ]);
  assert.equal(collector.environment.LOG_SERVER_HOST, "0.0.0.0");
  assert.equal(collector.ports, undefined, "log ingestion must not be published on the host");
  assert.ok(collector.volumes.includes("logs:/Server/logs"));
  assert.deepEqual(collector.healthcheck.test, [
    "CMD",
    "/usr/local/bin/gogame-tool",
    "healthcheck",
    "logServer",
  ]);
  for (const consumer of [
    "slots",
    "game-server-1",
    "game-server-2",
    "game-server-3",
    "game-server-4",
  ]) {
    assert.equal(compose.services[consumer].depends_on.logServer.condition, "service_healthy");
  }
  for (const name of ["game-server-1", "game-server-2", "game-server-3", "game-server-4"]) {
    assert.equal(compose.services.match.depends_on[name].condition, "service_healthy");
    assert.equal(compose.services.hall.depends_on[name].condition, "service_healthy");
    assert.deepEqual(compose.services[name].expose, ["11041", "11045"]);
  }
  assert.deepEqual(Object.keys(compose.services.slots.depends_on), ["logServer"]);
  for (const name of Object.keys(compose.services)) {
    assert.equal(
      compose.services[name].depends_on?.slots,
      undefined,
      `${name} must not wait for slots`,
    );
  }
  assert.deepEqual(compose.services.slots.expose, ["9748"]);
  const scaleOut = yaml.load(fs.readFileSync(path.join(root, "compose.scale-out.yaml"), "utf8"), {
    schema: yaml.DEFAULT_SCHEMA.extend(new yaml.Type("!override", { kind: "sequence" })),
  });
  assert.ok(scaleOut && typeof scaleOut === "object" && "services" in scaleOut);
  const { services } = scaleOut;
  assert.ok(services && typeof services === "object" && "game-server-5" in services);
  const fifth = services["game-server-5"];
  assert.ok(fifth && typeof fifth === "object" && "ports" in fifth);
  assert.deepEqual(fifth.ports, ["0.0.0.0:11145:11041", "0.0.0.0:11049:11045"]);
  const env = compose.services.hall.environment;
  assert.deepEqual(
    env,
    {
      GOGAME_DOCKER: "1",
      GOGAME_GAME_SERVER_COUNT: "4",
      NODE_ENV: "production",
      GOGAME_ENV: "prod",
      IS_DEV: "0",
    },
    "Compose only selects the container topology; business settings stay mounted",
  );
  assert.deepEqual(
    compose.services.match.depends_on["game-server-1"] &&
      Object.keys(compose.services.match.depends_on).sort(),
    ["game-server-1", "game-server-2", "game-server-3", "game-server-4"],
  );
  assert.ok(
    !fs.readFileSync(path.join(root, "compose.yaml"), "utf8").includes("${"),
    "Compose must run without .env interpolation",
  );
  assert.ok(!JSON.stringify(compose).includes("NGINX_CONFIG"));
});

test("central ecosystem resolves container DNS and ignores old business environment overrides", () => {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `
    delete process.env.LOG_SERVER_URL;
    delete process.env.LOG_SERVER_PORT;
    const config=require('./ecosystem.config.cjs');
    process.stdout.write(JSON.stringify(Object.fromEntries(config.apps.map(app=>[app.name,app.env]))));
  `,
    ],
    {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        GOGAME_DOCKER: "1",
        GOGAME_GAME_SERVER_COUNT: "",
        GOGAME_DATA_CENTER_SERVICE: "wrong-datacenter",
        GOGAME_DATA_CENTER_ADDRESS: "backend.example:50051",
        GOGAME_DATA_CENTER_TOKEN: "test-storage-token",
        GOGAME_REDIS_ADDRESS: "redis.example:6379",
        GOGAME_REDIS_USER: "test-user",
        GOGAME_REDIS_PASSWORD: "test-password",
        GOGAME_LOTTERY_ADDRESS: "lottery.example:50052",
        GOGAME_MATCH_CONTROL_SECRET: "test-control-secret",
        GOGAME_ADMIN_TOKEN: "test-admin-token",
        GOGAME_PUBLIC_HALL_URL: "http://172.21.211.219:10031",
        GOGAME_PUBLIC_CLIENT_URL: "http://172.21.211.219:10032",
        GOGAME_PUBLIC_GAME_WS_URL: "ws://172.21.211.219:10033",
        GOGAME_PUBLIC_HUNDRED_WS_URL: "ws://172.21.211.219:10033/hundred",
        GOGAME_CLIENT_WORKERS: "2",
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const { "gogame-logServer": collector, ...business } = JSON.parse(result.stdout);
  assert.equal(collector.GOGAME_SERVICE_CONFIG, undefined);
  const configs = Object.fromEntries(
    Object.entries<Pm2Environment>(business).map(([name, env]) => {
      assert.equal(env.LOG_SERVER_URL, "ws://logServer:9703");
      return [name, JSON.parse(env.GOGAME_SERVICE_CONFIG!)];
    }),
  );
  const hall = configs["gogame-hall"],
    match = configs["gogame-match"];
  assert.equal(hall.game_server, "game-server-1:11045");
  assert.equal(hall.hundred_server, "game-server-1:11045");
  assert.equal(hall.game_http_server, "game-server-1:11041");
  assert.equal(hall.match_server, "match:11040");
  assert.equal(hall.slots_server, "slots:9748");
  assert.equal(match.game_server, hall.game_server);
  assert.equal(match.server_port, 11040);
  assert.equal(match.registry_port, 10040);
  assert.deepEqual(
    hall.game_servers.map((node) => [node.id, node.slot, node.address]),
    [
      ["game-server-1", 0, "game-server-1:11045"],
      ["game-server-2", 1, "game-server-2:11045"],
      ["game-server-3", 2, "game-server-3:11045"],
      ["game-server-4", 3, "game-server-4:11045"],
    ],
  );
  for (const [slot, node] of hall.game_servers.entries()) {
    const server = configs["gogame-" + node.id];
    assert.equal(server.game_server_instance_slot, slot);
    assert.equal(server.game_server_instance_count, 4);
    assert.deepEqual(server.finance.banker_net_room_types, [31, 58, 59]);
    assert.equal(new URL(node.public_ws_url).port, String(10033 + slot));
    assert.equal(node.public_hundred_ws_url, `ws://8.217.56.130:${10033 + slot}/hundred`);
  }
  assert.equal(hall.game_server_legacy_index_count, 2);
  assert.equal(hall.public.hall_url, "http://8.217.56.130:10030");
  assert.equal(hall.public.client_url, hall.public.hall_url);
  assert.equal(hall.public.game_ws_url, "ws://8.217.56.130:10033");
  assert.equal(match.admin_token, "e7f64ce602ae54a9b8deec51820206f0");
  assert.ok(match.admin_token !== "test-admin-token");
  const { "gogame-slots": slots, ...rpcServices } = configs;
  assert.equal(slots.env, "prod");
  assert.equal(slots.server_ip, "0.0.0.0");
  assert.equal(slots.server_port, 9748);
  assert.deepEqual(slots.redis, hall.redis);
  assert.equal(slots.lottery_service, hall.lottery_service);
  assert.equal(slots.data_center_service, hall.data_center_service);
  assert.equal(slots.wallet.mode, "online");
  assert.equal(slots.data_center_token, hall.data_center_token);
  for (const config of Object.values<any>(rpcServices)) {
    assert.equal(config.data_center_service, "go-datacenter");
    assert.equal(config.data_center, undefined);
    assert.ok(config.data_center_token !== "test-storage-token");
    assert.deepEqual(config.redis, hall.redis);
    assert.ok(config.redis.host[0] !== "redis.example:6379");
    assert.ok(config.redis.user !== "test-user" && config.redis.pwd !== "test-password");
    assert.equal(config.lottery_service, "go-lottery");
    assert.equal(config.lottery, undefined);
    assert.equal(config.server_ip, "0.0.0.0");
    assert.equal(config.env, "prod");
    assert.equal(config.wallet.mode, "online");
  }
  assert.ok(match.match_control_secret !== "test-control-secret");
  assert.ok(match.match_control_secret === configs["gogame-game-server-1"].match_control_secret);
});
