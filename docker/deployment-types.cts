import type { GameServerNode, PublicEndpoints, RedisSettings } from "../shared/types.ts";

export type DeploymentService = "hall" | "match" | "game-server" | "client-web";
export interface DeploymentHealthBody {
  code?: unknown;
  data?: { service?: unknown; env?: unknown; hotVersion?: unknown } | null;
}
export interface DeploymentEnvironment {
  NODE_ENV?: "development" | "production";
  GOGAME_ENV?: "dev" | "prod";
  IS_DEV?: "0" | "1";
  GOGAME_SERVICE_CONFIG?: string;
  GOGAME_CONFIG_JSON?: string;
}
export interface Pm2Environment extends DeploymentEnvironment {
  NODE_ENV: "development" | "production";
  GOGAME_ENV: "dev" | "prod";
  IS_DEV: "0" | "1";
  GOGAME_SERVICE_CONFIG: string;
}
export interface Pm2Application {
  name: string;
  cwd: string;
  script: string;
  interpreter: string;
  exec_mode: "fork";
  instances: 1;
  watch: false;
  autorestart: boolean;
  min_uptime: number;
  max_restarts: number;
  restart_delay: number;
  kill_timeout: number;
  time: boolean;
  env: Pm2Environment;
  env_development?: Pm2Environment;
}
export interface Pm2Configuration {
  apps: Pm2Application[];
}
export interface DeploymentConfigurationView {
  apps: { name: string; env?: DeploymentEnvironment }[];
}
export interface DeploymentSettings {
  public?: PublicEndpoints;
  redis?: RedisSettings;
  game_servers?: readonly Pick<GameServerNode, "id">[];
}
export interface DeploymentInstanceSummary {
  id: string;
  draining: boolean;
  tables?: number;
  matches?: number;
}
export type DeploymentCheck =
  | { name: string; ok: true; instances?: DeploymentInstanceSummary[] }
  | { name: string; ok: false; error?: unknown };
export interface DeploymentExportMarker {
  generator?: unknown;
  serverFormat?: unknown;
}
export interface ProductionExporter {
  exportProduction(source?: string, destination?: string): Promise<void>;
}
