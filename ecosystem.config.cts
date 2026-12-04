import type { ServiceConfig, PublicEndpoints, GameServerNode } from "./shared/types.ts";
import type {
  DeploymentService,
  Pm2Environment,
  Pm2Application,
  Pm2Configuration,
} from "./docker/deployment-types.cts";
type ServiceName = DeploymentService;
const path: typeof import("node:path") = require("node:path");

// 四种服务的唯一默认配置入口；Docker 默认运行四个 game-server 实例。
// 项目使用 ESM，PM2 配置必须使用 .cjs 后缀。
const root = __dirname;
// 生产构建会将此值改为 false，移除 PM2 开发环境入口。
const developmentEnabled = true;
// Compose 设置此开关，内部地址自动使用容器服务名；不影响现有宿主机部署。
const docker = process.env.GOGAME_DOCKER === "1";
const gameHttpPort = 11041;
const gameWsPort = 11045;
const gameHttpAddress = `${docker ? "game-server-1" : "127.0.0.1"}:${gameHttpPort}`;
const matchAddress = docker ? "match:11040" : "127.0.0.1:11040";

// 公共内部依赖。填写主机:端口，不带 http:// 或 ws://。
// Docker 部署直接编辑挂载文件的这些字段即可，不需要 .env。
// process.env 是可选的外部覆盖；不使用时修改 || 右侧的配置值。
const common: ServiceConfig = {
  // Docker 开启 Redis 动态实例目录；新实例注册后 hall/match 自动发现，无需重排旧桌。
  game_server_directory: docker,
  // 百人实例按可信代理固定分配；同代理全部百人玩法共用该实例。
  // 从上一版固定槽位迁移时，原分片总数。保留它以避开以前预留的 roomIndex。
  game_server_legacy_index_count: 2,
  // 默认从共享 Redis 发现 go-datacenter。只在需要直连时设置地址覆盖。
  data_center_service: process.env.GOGAME_DATA_CENTER_SERVICE || "go-datacenter",
  data_center: process.env.GOGAME_DATA_CENTER_ADDRESS || undefined,
  // 可直接填写，也可通过 GOGAME_DATA_CENTER_TOKEN 环境变量提供；不要提交真实凭证。
  data_center_token: process.env.GOGAME_DATA_CENTER_TOKEN || "",
  redis: {
    host: [process.env.GOGAME_REDIS_ADDRESS || "172.21.211.214:6379"],
    user: process.env.GOGAME_REDIS_USER || "",
    pwd: process.env.GOGAME_REDIS_PASSWORD || "",
  },
  // 生产权威资金 gRPC 地址；支持原有 lottery.nodes/agents 映射。
  lottery: process.env.GOGAME_LOTTERY_ADDRESS || "",
  log: "",
};
// 比赛服务与游戏服务共用一份密钥，直接填右侧空字符串即可。
const matchControlSecret = process.env.GOGAME_MATCH_CONTROL_SECRET || "";

// 浏览器使用的对外地址：最外层 nginx 的地址，不是 Node 内部监听端口。
const publicProduction: PublicEndpoints = {
  // 不带 /21/0 和查询参数。
  hall_url: process.env.GOGAME_PUBLIC_HALL_URL || "https://game.example.com",
  // 不带版本目录，大厅自动拼接；nginx 转发到 client-web:4000。
  client_url: process.env.GOGAME_PUBLIC_CLIENT_URL || "https://game.example.com:8444",
  // 第一个 game-server 实例的公开入口；其余实例顺序使用相邻端口。
  game_ws_url: process.env.GOGAME_PUBLIC_GAME_WS_URL || "wss://game.example.com:8445",
  hundred_ws_url: process.env.GOGAME_PUBLIC_HUNDRED_WS_URL || "wss://game.example.com:8445/hundred",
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
// 第三方公开 WS 8445–8448 分别转发到宿主机 11045–11048。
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

const services: Record<ServiceName, ServiceConfig> = {
  hall: {
    // 同机 nginx 可改为 127.0.0.1；跨机器代理需监听可达的内网地址。
    server_ip: "0.0.0.0",
    server_port: 11042,
    // 服务间连接；hall 与 game-server/match 跨机器时改成对应内网 IP。
    game_server: configuredGameServers[0]!.address,
    hundred_server: configuredGameServers[0]!.address,
    game_http_server: gameHttpAddress,
    match_server: matchAddress,
  },
  "client-web": {
    server_ip: "0.0.0.0",
    // 多个 worker 共用该端口；nginx 只需一个 upstream。
    client_web_port: 4000,
    // auto 按 CPU 数选择，最多 4 个；也可填 1～64，1 为单进程。
    client_web_workers: process.env.GOGAME_CLIENT_WORKERS
      ? Number(process.env.GOGAME_CLIENT_WORKERS)
      : "auto",
  },
  "game-server": {
    server_ip: "0.0.0.0",
    server_port: gameHttpPort,
    game_ws_port: gameWsPort,
    // 与 match 的密钥必须相同；也可以在两处填写同一随机密钥。
    match_control_secret: matchControlSecret,
    finance: {
      provider: "lottery",
      // 全部现金玩法必须覆盖，刮刮乐使用原票务接口。
      room_types: [
        19, 24, 25, 26, 27, 28, 30, 31, 32, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62,
      ],
    },
  },
  match: {
    server_ip: "0.0.0.0",
    server_port: 11040,
    // 原 match 配置保留项；Node 业务不使用它直连 ES，查询仍经 data-center。
    elastic: { hosts: ["http://172.21.211.214:9200"], username: "elastic", password: "000000" },
    game_server: configuredGameServers[0]!.address,
    match_control_secret: matchControlSecret,
    // 独立的管理凭证，不是玩家 userToken。生产启用前必须填写。
    admin_token: process.env.GOGAME_ADMIN_TOKEN || "",
    // 可添加 { agent_id: 真实代理ID, token: '独立代理凭证' }，各凭证必须唯一。
    admin_agents: [],
    tournament_scheduler: true,
  },
};

function configuration(
  service: ServiceName,
  development: boolean,
  gameServerNode: GameServerNode | null = null,
): ServiceConfig {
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
  service: ServiceName,
  development: boolean,
  gameServerNode: GameServerNode | null = null,
): Pm2Environment {
  const selectedNode =
    gameServerNode && gameServers(development).find((node) => node.id === gameServerNode.id);
  const config = configuration(service, development, selectedNode);
  return {
    NODE_ENV: development ? "development" : "production",
    GOGAME_ENV: development ? "dev" : "prod",
    IS_DEV: development ? "1" : "0",
    // PM2 将完整配置快照传给对应服务；client-web worker 继承同一快照。
    GOGAME_SERVICE_CONFIG: JSON.stringify(config),
  };
}

function app(
  service: ServiceName,
  name: string = service,
  gameServerNode: GameServerNode | null = null,
): Pm2Application {
  return {
    name: `gogame-${name}`,
    cwd: root,
    script: path.join(root, service, "src", "boot.ts"),
    interpreter: process.execPath,
    // client-web owns its own Node cluster; PM2 manages only its primary.
    exec_mode: "fork",
    instances: 1,
    // Business modules already hot reload without dropping resident connections.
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

module.exports = {
  apps: [
    ...configuredGameServers.map((node) => app("game-server", node.id, node)),
    app("match"),
    app("client-web"),
    app("hall"),
  ],
} satisfies Pm2Configuration;
