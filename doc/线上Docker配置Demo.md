# 线上 Docker 部署手册

本手册按你的服务器配置。Docker 宿主机是 **172.21.211.219**，Redis 是 **172.21.211.219:9531**。一共启动八个容器：日志、大厅、电子服务、比赛和四个独立的游戏服。

| 项目 | 路径或地址 |
| --- | --- |
| Compose 所在目录 | `/root/games/go/game-server` |
| 生产包和挂载配置 | `/opt/gogame/production` |
| 独立静态资源 | `/opt/gogame/static`，仅挂给 hall |
| Docker 镜像 | `gogame-node:production` |
| Nginx 公网 IP | `8.217.56.130` |

容器由 PM2 读取生产包的 `ecosystem.config.cjs`，按 `shared/cjs-manifest.json` 运行 JSC 字节码或纯 JS。源码用于构建镜像。部署时编辑导出的 `/opt/gogame/production/ecosystem.config.cjs`，Compose 将它作为 `/Server/ecosystem.config.cjs` 挂载给 PM2。gogame 的业务配置集中在这份文件，Docker 无需另外创建 `.env`。

线上可以只接收编译好的生产包、配套镜像、Compose 配置和独立静态资源。JSC 包要使用与编译时一致的 Node.js、V8、操作系统和 CPU 架构。生产包保留 CJS 配置、清单和协议文件。运行时使用同一发行版本的镜像与导出包。

## 1. 准备镜像和静态资源

本例网关通过宿主机内网 IP 访问电子服务。部署前把 `compose.yaml` 的 `services.slots.ports` 改为 `["172.21.211.219:9748:9748"]`，仅允许网关访问该端口。同机 nginx 可使用默认的 `127.0.0.1:9748:9748`。

将 `hall/`、`client/`（含 `slots/`）和 `avator/` 放到 `/opt/gogame/static/` 下。只给 hall 挂载该目录；镜像构建及生产包导出无需静态资源。

线上只拿到编译产物时，将配套的 `compose.yaml` 放到 `/root/games/go/game-server`，用 `docker load -i 镜像文件.tar` 导入镜像，再进入第 2 节。只有构建机需要完整源码，在构建机的源码目录执行：

```bash
(
  set -e
  cd /root/games/go/game-server

  docker compose config --quiet
  docker compose build hall
  docker image inspect gogame-node:production --format '{{.Id}}'
)
```

所有容器共用一个镜像，所以构建一次即可。镜像需要包含支持日志收集和 lottery Redis 发现的新版代码。已有该版本镜像时，可以直接下一步。

构建机可用 `docker save -o gogame-node-production.tar gogame-node:production` 生成供线上导入的镜像文件。镜像和 JSC 包使用同一构建产物，静态资源另行传输。

## 2. 导出生产包

在 `/root/games/go/game-server` 执行。导出从已准备好的镜像读取编译结果，目标 `/opt/gogame/production` 是 Compose 的宿主机挂载目录。已收到配套的完整生产包时，可以直接解包到该目录。

首次导出要求目标目录为空。已有生产包时保留其中的线上配置。更新版本时先将新镜像导出到另一个空目录，再按维护流程切换 Compose 挂载。

```bash
(
  set -e
  cd /root/games/go/game-server
  prod=/opt/gogame/production
  mkdir -p "$prod"
  tool=/usr/local/bin/gogame-tool
  args=(--rm --user 0 --entrypoint "$tool")
  args+=(--mount "type=bind,source=$prod,target=/export")
  args+=(gogame-node:production export-production)
  docker run "${args[@]}"
  test -s "$prod/ecosystem.config.cjs"
  chown -R 10001:10001 "$prod"
)
```

导出后，/opt/gogame/production 包含 ecosystem.config.cjs、logServer/、hall/、slots/、match/、game-server/ 和 shared/。static 单独部署到 /opt/gogame/static。线上使用镜像导出的 CJS。

`gogame-tool` 使用镜像内 `/usr/local/lib/gogame/` 的工具，工具的执行格式与挂载包的 JS 或 JSC 格式无关。Docker 工具和镜像依赖不会导出到宿主机。

### 更新已部署的 JSC 生产包

维护窗口内结清牌局和资金责任后执行。以下命令适用于钱包进房修复。构建后先在无网络容器里验证玩家尚未连接游戏服时的带入查询，探针通过后再导出和切换生产包。

```bash
(
  set -e
  cd /root/games/go/game-server
  prod=/opt/gogame/production
  image=gogame-node:production
  wallet=game-server/src/wallet/authoritative
  test -s "$prod/ecosystem.config.cjs"
  grep -qF 'const loadedAccounts = new Set<string>()' "$wallet.ts" || {
    echo "源码缺少钱包进房修复，先同步新版源码" >&2
    exit 1
  }

  docker compose build --build-arg GOGAME_SERVER_FORMAT=jsc hall
  docker run --rm -i --network none --workdir /Server --entrypoint node "$image" - <<'NODE'
require("bytenode");
const { join } = require("node:path");
const root = process.cwd();
const { load } = require(join(root, "shared/cjs-runtime.jsc"));

(async () => {
  const { createAuthoritativeWallet } = await load(
    join(root, "game-server/src/wallet/authoritative.jsc")
  );
  let reads = 0;
  const wallet = createAuthoritativeWallet({
    common: {
      async cashRead() {
        reads++;
        return { balance: 1000, carry: null, revision: 0, ttlMs: 0 };
      },
      async cashApply() { throw new Error("unexpected cash write"); }
    }
  });
  const account = { userId: 42, agentId: 1, currency: "CNY" };
  const registry = { sessions: new Map(), tables: new Map() };
  const carry = await wallet.run(() => wallet.refreshCarry(account), { registry });
  if (carry !== null || reads !== 1) throw new Error("unexpected carry probe result");
  console.log("CARRY_PROBE_OK");
})().catch(error => {
  console.error("CARRY_PROBE_FAILED:", error.message);
  process.exitCode = 1;
});
NODE

  stage=$(mktemp -d /opt/gogame/production.next.XXXXXX)
  docker run --rm --user 0 --entrypoint /usr/local/bin/gogame-tool \
    --mount "type=bind,source=$stage,target=/export" \
    "$image" export-production
  test -s "$stage/$wallet.jsc"
  # 从原配置迁入真实凭证和后端地址，保留新版应用清单和单一 Web 入口。
  vi "$stage/ecosystem.config.cjs"
  chown -R 10001:10001 "$stage"

  previous="$stage.previous"
  docker compose stop
  mv -T "$prod" "$previous"
  mv -T "$stage" "$prod"
  printf '旧生产包保存在 %s\n' "$previous"
  docker compose up -d --remove-orphans --no-build --force-recreate --wait --wait-timeout 180 hall
  docker compose up -d --no-build --force-recreate slots
  docker compose ps
)
```

检查镜像、宿主机和容器中钱包模块的 SHA-256。完成上面的更新后，六次输出的第一列应一致。

```bash
cd /root/games/go/game-server
wallet=game-server/src/wallet/authoritative.jsc
docker run --rm --entrypoint sha256sum gogame-node:production "/Server/$wallet"
sha256sum "/opt/gogame/production/$wallet"
for service in game-server-{1..4}; do
  docker compose exec -T "$service" sha256sum "/Server/$wallet"
done
```

## 3. 修改生产配置

```bash
vi /opt/gogame/production/ecosystem.config.cjs
```

找到下面三个配置块并修改值，保留文件里的 PM2 入口、服务配置和实例生成逻辑。填入实际凭证。以下公开地址对应本机的 HTTP/WS 网关。

```js
const common = {
  game_server_directory: docker,
  game_server_legacy_index_count: 2,
  data_center_service: "go-datacenter",
  data_center_token: "<与 Go data-center 一致的存储凭证>",
  redis: {
    host: ["172.21.211.219:9531"],
    user: "",
    pwd: "<Redis 密码，无密码则留空>",
  },
  lottery_service: "go-lottery",
  log: "",
};

const matchControlSecret = "<比赛服与游戏服共用的随机签名密钥>";

const publicProduction = {
  hall_url: "http://8.217.56.130:10030",
  game_ws_url: "ws://8.217.56.130:10033",
  hundred_ws_url: "ws://8.217.56.130:10033/hundred",
};
```

- data-center 和 lottery 都从 Redis DB 0 发现。data-center 有多个注册实例时，每条 gRPC 客户端连接随机选择一个，注册消失后重新选择。旧版 `data_center` 固定地址已不参与解析。lottery 默认要求一个有效地址，已有 `lottery.nodes/agents` 路由时继续沿用。
- 注册地址要能从 Docker 容器访问。两个 Redis 键前缀分别是 `/grpc/registry/go-datacenter/` 和 `/grpc/registry/go-lottery/`。新版 Go data-center 在实际加载的 `config.yaml` 顶层读取 `gogame_storage_token`。它要与 gogame 生产 CJS 的 `common.data_center_token` 一致。升级 Go 程序后再按 YAML 配置启动。
- 比赛签名密钥可以用 openssl rand -hex 32 生成，填一次即可。配置文件里的 services.match.admin_token 是 web-api 调用比赛服务的独立凭证，使用另一个随机值。

```bash
chown 10001:10001 /opt/gogame/production/ecosystem.config.cjs
chmod 640 /opt/gogame/production/ecosystem.config.cjs
```

## 4. 配置网关和比赛后台

按 [Nginx 配置](deploy/gogame-10030-10036.conf) 发布以下端口。后台使用 `10031`。游戏服 2～4 的公开 WS 端口由第一个公开端口依次加 1。

| 平台公开入口 | 普通 HTTP 上游 | WS 上游 |
| --- | --- | --- |
| http://8.217.56.130:10030 | 172.21.211.219:11042 大厅、游戏资源与 API | — |
| 同一入口 POST /web-api/、/game-api/ | 172.21.211.219:9748 电子业务 | — |
| 8.217.56.130:10033 | 172.21.211.219:11041 | 172.21.211.219:11045 游戏服 1 |
| 8.217.56.130:10034 | 172.21.211.219:11142 | 172.21.211.219:11046 游戏服 2 |
| 8.217.56.130:10035 | 172.21.211.219:11143 | 172.21.211.219:11047 游戏服 3 |
| 8.217.56.130:10036 | 172.21.211.219:11144 | 172.21.211.219:11048 游戏服 4 |

每个公开游戏入口的 / 和 /hundred 都固定转到对应游戏服。带 WebSocket Upgrade 的请求走 WS 上游，保留 Upgrade、Connection 和原路径。

大厅、捕鱼、游戏 iframe、静态资源走 `10030 → hall:11042`，电子 API 走 `10030 → slots:9748`。保留请求 Host、路径和查询参数。先更新 slots 容器映射及网关，执行 `nginx -t` 并 reload，确认分流后再升级 hall。不要向公网开放 9748 或恢复旧资源端口。首次迁移须使用新版生产 CJS，把原凭证和后端配置逐项迁入，备份后在维护窗口切换。

比赛后台从现有 NewAdminclient 进入。平台网关把 `/api/auth/v1/gogame-match/*` 转发给 web-api，保留路径。`web-api/config.yaml` 中的 `match_admin_token` 与 `services.match.admin_token` 一致。Match 使用 `registry_addr: '172.21.211.219'` 和 `registry_port: 10040` 注册到 Redis。这个内网入口应能从 web-api 访问，并转发到 Match 容器的 `11040`。

## 5. 启动并验收

先用临时容器检查镜像和挂载包是否兼容。它使用 `hall` 的正式挂载，以容器自己的运行账号检查配置、JSC 入口与静态资源。命令不启动应用，也不会输出凭证。

```bash
cd /root/games/go/game-server
docker compose config --quiet
docker compose run --rm --no-deps -T --entrypoint node hall - <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const root = '/Server';
const manifest = require(root + '/shared/cjs-manifest.json');
const config = require(root + '/ecosystem.config.cjs');
const ext = manifest.bytecodeTarget ? '.jsc' : '.js';
require(root + '/shared/cjs-runtime' + ext);
if (config.apps.length !== 8) throw Error('Expected eight production apps');
for (const app of config.apps) {
  if (!app.script.endsWith(ext)) throw Error('Wrong entry format: ' + app.name);
  if (app.name !== 'gogame-slots') fs.accessSync(app.script, fs.constants.R_OK);
}
const assets = path.join(root, 'static');
for (const file of ['hall/21/0/index.html', 'client/2.0.1279/index.html', 'avator']) {
  fs.accessSync(path.join(assets, file), fs.constants.R_OK);
}
console.log('Bundle preflight OK:', ext, process.version, process.platform, process.arch);
NODE
```

看到 `Bundle preflight OK` 后再启动八个容器。若资源包用了别的客户端版本，将命令里的 `2.0.1279` 换成对应目录。

```bash
(
  set -e
  cd /root/games/go/game-server
  prod=/opt/gogame/production

  for file in ecosystem.config.cjs shared/cjs-manifest.json; do
    test -s "$prod/$file" || { echo "生产包缺少：$prod/$file" >&2; exit 1; }
  done
  assets=/opt/gogame/static
  for file in hall/21/0/index.html client/2.0.1279/index.html; do
    test -s "$assets/$file" || { echo "Missing asset: $assets/$file" >&2; exit 1; }
  done
  test -d "$assets/avator" || { echo "Missing avatar directory: $assets/avator" >&2; exit 1; }
  entries=(
    logServer/src/boot
    hall/src/boot
    match/src/boot
    slots/src/boot
    game-server/src/boot
    shared/cjs-runtime
  )
  for entry in "${entries[@]}"; do
    test -s "$prod/$entry.jsc" || test -s "$prod/$entry.js" || {
      echo "生产包缺少：$prod/$entry.jsc 或 $prod/$entry.js" >&2
      exit 1
    }
  done

  docker compose up -d --remove-orphans --no-build --wait --wait-timeout 180 hall
  docker compose up -d --no-build slots
  docker compose ps
)
```

日志服务先就绪；hall 不等 slots。电子服务独立检查 `docker compose exec slots /usr/local/bin/gogame-tool healthcheck slots`，并核对宿主机 `static/client/slots`。在服务器验收大厅主链：

```bash
cd /root/games/go/game-server

curl -fsS http://127.0.0.1:11042/health
curl -fsS http://127.0.0.1:10040/health
for port in 11041 11142 11143 11144; do
  curl -fsS "http://127.0.0.1:$port/"
  printf '\n'
done
curl -fsSI http://127.0.0.1:11042/2.0.1279/
docker compose exec -T hall /usr/local/bin/gogame-tool validate-deployment /Server
```

大厅、比赛、四个游戏服的健康响应应显示 `env=prod`，游戏服应显示 `wallet=online`。最后一条命令检查公开大厅、资源、Redis 实例目录以及四个游戏服的主 WS 和 `/hundred` 心跳。再用正式 open-api 登录链接走一次大厅进房，并在 NewAdminclient 选择代理查看比赛列表。

## 6. 常见报错

| 报错 | 检查项 |
| --- | --- |
| ENOENT: /build/static | 使用了旧 Dockerfile。新版 Docker 构建使用 `--no-static`；资源随 hall 单独挂载。 |
| bind source path does not exist | 核对报错指向 `/opt/gogame/production` 还是 `/opt/gogame/static`，补齐对应包。 |
| 找不到旧版 gogame-export.cjs | 新镜像使用 `/usr/local/bin/gogame-tool export-production`。复制第 2 节完整命令块。 |
| Incompatible JSC bundle 或 cachedDataRejected | 核对发行镜像和挂载包是否配套。检查 Node.js、V8、操作系统和 CPU 架构，在兼容的构建环境重新生成。 |
| lottery 连接失败或超时 | 确认已构建新版、Redis 地址正确，go-lottery 有一个有效注册地址且容器可达。 |
| 容器没通过健康检查 | 运行 docker compose ps 和 docker compose logs --tail=100 服务名，查看第一个失败的服务。 |
| 公网 /health 返回 HTML | 检查平台网关的大厅入口是否转向 11042。 |
| HTTP 正常，游戏 WS 连不上 | 检查升级请求是否走 11045～11048，普通 HTTP 仍走表中对应端口。 |
