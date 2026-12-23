import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type WebSocketClient from "ws";
import path from "node:path";
import { createRequire } from "node:module";
import type { CjsManifest } from "./scripts/cjs-types";
import type { ServiceConfig, PublicEndpoints, GameServerNode } from "./shared/types";
import type {
  DeploymentService,
  Pm2Environment,
  Pm2Application,
  Pm2Configuration,
} from "./docker/deployment-types";
type Pm2Service = DeploymentService | "slots";
type BusinessService = Exclude<Pm2Service, "logServer">;

// Docker 默认运行一个日志服务和四个 game-server 实例。
// PM2 reads the .cjs configuration; only source service entries need tsx.
const root = import.meta.dirname;
// 生产构建会将此值改为 false，移除 PM2 开发环境入口。
const developmentEnabled = true;

function productionExtension(): ".js" | ".jsc" {
  const requireBundle = createRequire(import.meta.url);
  const { bytecodeTarget: target }: CjsManifest = requireBundle("./shared/cjs-manifest.json");
  if (!target) return ".js";
  if (
    target.node !== process.versions.node ||
    target.v8 !== process.versions.v8 ||
    target.platform !== process.platform ||
    target.arch !== process.arch
  ) {
    throw new Error(
      `Incompatible JSC bundle: built for Node ${target.node}, V8 ${target.v8}, ${target.platform}/${target.arch}; ` +
        `running Node ${process.versions.node}, V8 ${process.versions.v8}, ${process.platform}/${process.arch}. Rebuild on the deployment target.`,
    );
  }
  requireBundle("bytenode");
  return ".jsc";
}

const entryExtension = developmentEnabled ? ".ts" : productionExtension();
const nodeArgs = developmentEnabled
  ? ["--import", "tsx"]
  : entryExtension === ".jsc"
    ? ["--require", path.join(root, "ecosystem.config.cjs")]
    : undefined;
// Compose 自动传入运行拓扑，部署人员只在本文件填写业务配置。
const docker = process.env.GOGAME_DOCKER === "1";
const gameHttpPort = 11041;
const gameWsPort = 11045;
const gameHttpAddress = `${docker ? "game-server-1" : "127.0.0.1"}:${gameHttpPort}`;
const matchAddress = docker ? "match:11040" : "127.0.0.1:11040";

// 公共内部依赖。填写主机:端口，不带 http:// 或 ws://。
// Docker 部署直接编辑导出的 ecosystem.config.cjs。
const common: ServiceConfig = {
  // Docker 开启 Redis 动态实例目录；新实例注册后 hall/match 自动发现，无需重排旧桌。
  game_server_directory: docker,
  // 百人实例按可信代理固定分配；同代理全部百人玩法共用该实例。
  // 从上一版固定槽位迁移时，原分片总数。保留它以避开以前预留的 roomIndex。
  game_server_legacy_index_count: 2,
  // 从共享 Redis 发现 go-datacenter。
  data_center_service: "go-datacenter",
  data_center_token: "d07687a19662d989660ba4d6f716448add620758131383ce70dba13bf88cd6d9",
  redis: {
    host: ["172.21.211.219:9531"],
    user: "",
    pwd: "",
  },
  // 默认从共享 Redis 发现 go-lottery。显式 lottery 地址或代理路由可覆盖。
  lottery_service: "go-lottery",
  log: "",
};
// 比赛服务与游戏服务共用一份密钥，线上在导出的配置中填写。
const matchControlSecret = "bf168675df81c7e1d03c3c5257484e545eb9b72d8e8dc47e87cf87d3c2511443";

// 浏览器使用的对外地址：最外层 nginx 的地址，不是 Node 内部监听端口。
const publicProduction: PublicEndpoints = {
  // 不带 /21/0 和查询参数。
  hall_url: "http://8.217.56.130:10030",
  // 不带版本目录，大厅自动拼接；nginx 转发到 client-web:4000。
  client_url: "http://8.217.56.130:10032",
  // 第一个 game-server 实例的公开入口；其余实例顺序使用相邻端口。
  game_ws_url: "ws://8.217.56.130:10033",
  hundred_ws_url: "ws://8.217.56.130:10033/hundred",
};
// npm run dev / PM2 --env development 使用；生产不要使用开发凭证。
const publicDevelopment: PublicEndpoints = {
  hall_url: "http://127.0.0.1:11042",
  client_url: "http://127.0.0.1:4000",
  game_ws_url: `ws://127.0.0.1:${gameWsPort}`,
  hundred_ws_url: `ws://127.0.0.1:${gameWsPort}/hundred`,
};

function withPort(value: string, port: number): string {
  const url = new URL(value);
  url.port = String(port);
  return url.toString();
}

// Docker 默认四个实例；在线新增实例通过 Redis 目录发现，旧桌归属保持不变。
// 当前公开 WS 10033–10036 分别转发到宿主机 11045–11048。
// compose.scale-out.yaml 仅为第五实例传入 5，无需改动现有容器。
const gameServerCount = docker ? Number(process.env.GOGAME_GAME_SERVER_COUNT || 4) : 1;
if (!Number.isSafeInteger(gameServerCount) || gameServerCount < 1 || gameServerCount > 64)
  throw new Error("game-server count must be 1..64");
function gameServers(development: boolean): GameServerNode[] {
  const publicConfig = development ? publicDevelopment : publicProduction;
  const basePort = Number(
    new URL(publicConfig.game_ws_url!).port || (development ? gameWsPort : 8445),
  );
  return Array.from({ length: gameServerCount }, (_, slot) => ({
    id: `game-server-${slot + 1}`,
    slot,
    address: `${docker ? `game-server-${slot + 1}` : "127.0.0.1"}:${gameWsPort}`,
    public_ws_url:
      slot === 0 ? publicConfig.game_ws_url : withPort(publicConfig.game_ws_url!, basePort + slot),
    // 每实例都提供百人连接；hall 按代理固定归属返回对应辅助入口。
    public_hundred_ws_url:
      slot === 0
        ? publicConfig.hundred_ws_url
        : withPort(publicConfig.hundred_ws_url!, basePort + slot),
  }));
}
const configuredGameServers = gameServers(false);

const services: Record<BusinessService, ServiceConfig> = {
  slots: { server_ip: "127.0.0.1", server_port: 9748 },
  hall: {
    // 同机 nginx 可改为 127.0.0.1；跨机器代理需监听可达的内网地址。
    server_ip: "0.0.0.0",
    server_port: 11042,
    // 服务间连接；hall 与 game-server/match 跨机器时改成对应内网 IP。
    game_server: configuredGameServers[0]!.address,
    hundred_server: configuredGameServers[0]!.address,
    game_http_server: gameHttpAddress,
    match_server: matchAddress,
    ...(docker ? { client_web: "client-web:4000" } : {}),
  },
  "client-web": {
    server_ip: "0.0.0.0",
    // 多个 worker 共用该端口；nginx 只需一个 upstream。
    client_web_port: 4000,
    // auto 按 CPU 数选择，最多 4 个；也可填 1～64，1 为单进程。
    client_web_workers: "auto",
  },
  "game-server": {
    server_ip: "0.0.0.0",
    server_port: gameHttpPort,
    game_ws_port: gameWsPort,
    // 与 match 的密钥必须相同；也可以在两处填写同一随机密钥。
    match_control_secret: matchControlSecret,
    finance: {
      provider: "lottery",
      banker_net_room_types: [31, 58, 59],
      // 全部现金玩法必须覆盖，刮刮乐使用原票务接口。
      room_types: [
        19, 24, 25, 26, 27, 28, 30, 31, 32, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62,
      ],
    },
  },
  match: {
    server_ip: "0.0.0.0",
    server_port: 11040,
    registry_addr: "172.21.211.219",
    registry_port: 10040,
    // 原 match 配置保留项；Node 业务不使用它直连 ES，查询仍经 data-center。
    elastic: { hosts: ["http://172.21.211.219:9530"], username: "elastic", password: "000000" },
    game_server: configuredGameServers[0]!.address,
    match_control_secret: matchControlSecret,
    // 独立的管理凭证，不是玩家 userToken。生产启用前必须填写。
    admin_token: "e7f64ce602ae54a9b8deec51820206f0",
    // 可添加 { agent_id: 真实代理ID, token: '独立代理凭证' }，各凭证必须唯一。
    admin_agents: [],
    tournament_scheduler: true,
  },
};

function configuration(
  service: BusinessService,
  development: boolean,
  gameServerNode: GameServerNode | null = null,
): ServiceConfig {
  if (service === "slots") {
    if (development) return { ...services.slots, env: "dev" };
    return {
      ...services.slots,
      env: "prod",
      redis: common.redis,
      data_center_service: common.data_center_service,
      data_center_token: common.data_center_token,
      lottery_service: common.lottery_service,
      wallet: { mode: "online" },
      // 48 当前为估算卷轴，正式资金合同与赔率验收后才可开放新下注。
      slots_paid_enabled: false,
    };
  }
  return {
    ...common,
    ...services[service],
    game_servers: gameServers(development),
    ...(service === "game-server" && gameServerNode
      ? {
          game_server_instance_id: gameServerNode.id,
          game_server_instance_slot: gameServerNode.slot,
          game_server_instance_count: gameServers(development).length,
          game_server_public_ws_url: gameServerNode.public_ws_url,
        }
      : {}),
    env: development ? "dev" : "prod",
    wallet: development ? { mode: "local", local_balance: 1000000 } : { mode: "online" },
    // hall 与 client-web 使用同一组 public，避免两份地址不一致。
    ...(["hall", "client-web"].includes(service)
      ? { public: development ? publicDevelopment : publicProduction }
      : {}),
  };
}

function environment(
  service: Pm2Service,
  development: boolean,
  gameServerNode: GameServerNode | null = null,
): Pm2Environment {
  const profile: Pm2Environment = {
    NODE_ENV: development ? "development" : "production",
    GOGAME_ENV: development ? "dev" : "prod",
    IS_DEV: development ? "1" : "0",
  };
  if (service === "logServer") return profile;
  const selectedNode =
    gameServerNode && gameServers(development).find((node) => node.id === gameServerNode.id);
  return {
    ...profile,
    LOG_SERVER_URL:
      process.env.LOG_SERVER_URL ??
      `ws://${docker ? "logServer" : "127.0.0.1"}:${process.env.LOG_SERVER_PORT ?? 9703}`,
    GOGAME_SERVICE_CONFIG: JSON.stringify(configuration(service, development, selectedNode)),
  };
}

function app(
  service: Pm2Service,
  name: string = service,
  gameServerNode: GameServerNode | null = null,
): Pm2Application {
  return {
    name: `gogame-${name}`,
    cwd: root,
    script: path.join(root, service, "src", "boot" + entryExtension),
    interpreter: process.execPath,
    ...(nodeArgs && { node_args: nodeArgs }),
    ...(service === "logServer" && { wait_ready: true, listen_timeout: 30000 }),
    // client-web owns its own Node cluster; PM2 manages only its primary.
    exec_mode: "fork",
    instances: 1,
    // Deployments replace code explicitly; file edits must not restart a service.
    watch: false,
    autorestart: true,
    min_uptime: 30000,
    max_restarts: 5,
    restart_delay: 5000,
    // client-web drains requests for up to 10s; allow cluster cleanup to finish.
    kill_timeout: 15000,
    time: true,
    env: environment(service, false, gameServerNode),
    ...(developmentEnabled ? { env_development: environment(service, true, gameServerNode) } : {}),
  };
}

export const apps: Pm2Configuration["apps"] = [
  app("logServer"),
  ...configuredGameServers.map((node) => app("game-server", node.id, node)),
  app("match"),
  app("client-web"),
  app("hall"),
  app("slots"),
];

// `npm start` executes this config; PM2 configuration loads and JSC preloads do not.
if (!developmentEnabled && import.meta.main) void startProduction();

async function startProduction(): Promise<void> {
  const bundleRequire = createRequire(import.meta.url);
  const start = [
    bundleRequire.resolve("pm2/bin/pm2"),
    "start",
    path.join(root, "ecosystem.config.cjs"),
    "--only",
  ];
  const [collector, ...consumers] = apps;
  const startId = randomUUID();
  execFileSync(process.execPath, [...start, collector!.name, "--update-env"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, GOGAME_LOGSERVER_START_ID: startId },
  });
  // PM2 can finish wait_ready on timeout or early exit; another listener is not this collector.
  const bind = process.env.LOG_SERVER_HOST ?? "127.0.0.1";
  const host = bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "::1" : bind;
  const WebSocket: typeof WebSocketClient = bundleRequire("ws");
  const authority = host.includes(":") ? `[${host}]` : host;
  const socket = new WebSocket(`ws://${authority}:${process.env.LOG_SERVER_PORT ?? 9703}/ready`);
  const identity = Promise.withResolvers<string>();
  socket.once("message", (data) => identity.resolve(String(data)));
  socket.once("error", identity.reject);
  socket.once("close", () =>
    identity.reject(new Error("logServer closed before identifying itself")),
  );
  const timeout = setTimeout(
    () => identity.reject(new Error("logServer readiness timed out")),
    4000,
  );
  try {
    if ((await identity.promise) !== startId)
      throw new Error("Another logServer answered the readiness check");
  } finally {
    clearTimeout(timeout);
    socket.terminate();
  }
  execFileSync(process.execPath, [...start, consumers.map(({ name }) => name).join(",")], {
    cwd: root,
    stdio: "inherit",
  });
}
