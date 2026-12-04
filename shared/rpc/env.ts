import type { ServiceConfig } from "../types.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import yaml from "js-yaml";

const require = createRequire(import.meta.url);
const ecosystemFile = fileURLToPath(new URL("../../ecosystem.config.cjs", import.meta.url));
export interface LoadServiceOptions {
  argv?: readonly string[];
  environment?: NodeJS.ProcessEnv;
}
interface ConfiguredApp {
  name: string;
  env: { GOGAME_SERVICE_CONFIG: string };
  env_development?: { GOGAME_SERVICE_CONFIG: string };
}

// Startup-only configuration: PM2 snapshot first, otherwise the central file.
// --config retains explicit legacy YAML support for external tools and fixtures.
export function loadServiceConfig(
  service: string,
  { argv = process.argv, environment = process.env }: LoadServiceOptions = {},
): ServiceConfig {
  if (!["hall", "match", "client-web", "game-server"].includes(service))
    throw new Error("Unknown service: " + service);
  const index = argv.indexOf("--config");
  let config: unknown;
  if (index >= 0) {
    const file = argv[index + 1];
    if (!file) throw new Error("--config requires a file path");
    config = yaml.load(fs.readFileSync(path.resolve(file), "utf8"));
  } else if (environment.GOGAME_SERVICE_CONFIG) {
    config = JSON.parse(environment.GOGAME_SERVICE_CONFIG);
  } else {
    const apps: ConfiguredApp[] = require(ecosystemFile).apps;
    const app =
      service === "game-server"
        ? apps.find(
            (item) =>
              item.name === `gogame-${environment.GOGAME_GAME_SERVER_ID || "game-server-1"}`,
          )
        : apps.find((item) => item.name === `gogame-${service}`);
    if (!app) throw new Error(`No PM2 configuration found for ${service}`);
    const mode = String(environment.GOGAME_ENV || environment.NODE_ENV || "").toLowerCase();
    const production =
      environment.IS_DEV === "0" ||
      (environment.IS_DEV !== "1" && ["prod", "production", "online", "0"].includes(mode));
    const selected = production ? app.env : app.env_development || app.env;
    config = JSON.parse(selected.GOGAME_SERVICE_CONFIG);
  }
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("Invalid service configuration");
  return config as ServiceConfig;
}

let isDevMode = true;
let rpcConfig: ServiceConfig = {};
loadEnv();

export function loadEnv(config: ServiceConfig = {}): void {
  rpcConfig = config || {};
  const raw = String(
    process.env.GOGAME_ENV || config.env || process.env.IS_DEV || process.env.NODE_ENV || "dev",
  ).toLowerCase();
  isDevMode = raw !== "prod" && raw !== "production" && raw !== "online" && raw !== "0";
  if (raw === "0" || raw === "false") {
    isDevMode = false;
  }
  if (process.env.IS_DEV === "1") {
    isDevMode = true;
  }
  if (process.env.IS_DEV === "0") {
    isDevMode = false;
  }
}

export const env = {
  get isDev() {
    return isDevMode;
  },
  get config() {
    return rpcConfig;
  },
};
