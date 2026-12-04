import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeRpc, env, initRpc, loadServiceConfig } from "../../shared/rpc/index.ts";
import { watchHot } from "./hot.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type { RequestListener } from "node:http";
import type { MatchAppExports } from "./http-types.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function loadConfig() {
  return loadServiceConfig("match");
}

async function main() {
  const config = loadConfig();
  const log = console;
  const rpc = await initRpc(config, log);
  const runtime: GameRuntime = {
    config,
    log,
    hotVersion: 0,
    rpc,
    store: rpc.lobby,
    bus: rpc.bus,
    env: env.isDev ? "dev" : "prod",
  };

  let app: RequestListener = (req, res) => {
    res.statusCode = 503;
    res.end("match loading");
  };
  const server = http.createServer((req, res) => app(req, res));
  const addr = `${config.server_ip || "0.0.0.0"}:${config.server_port || 11040}`;

  async function apply(mod: MatchAppExports, version: string, reason: string) {
    runtime.hotVersion = version;
    const next = await mod.createApp(runtime);
    app = next;
    log.info(`[match] hot loaded v=${version} reason=${reason || "boot"}`);
  }

  const reload = watchHot({
    dir: here,
    extraDirs: [path.resolve(here, "../../shared")],
    entry: path.join(here, "create-app.ts"),
    skip: (rel) => rel.endsWith("boot.ts") || rel.endsWith(".test.ts") || rel.endsWith("hot.ts"),
    onReload: apply,
    log,
  });
  await reload("boot");

  await new Promise<void>((resolve) =>
    server.listen(config.server_port || 11040, config.server_ip || "0.0.0.0", resolve),
  );
  log.info(`[match] listening ${addr} env=${runtime.env}`);

  const shutdown = async () => {
    server.close();
    await closeRpc();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
