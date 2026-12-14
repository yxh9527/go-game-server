# Docker Compose 部署：日志收集与四类业务服务

第一次部署可以按 [线上 Docker 配置 Demo](线上Docker配置Demo.md) 配置镜像、端口、网关和生产凭证。

默认共八个容器：一个 logServer、hall、match、client-web 和四个 game-server。多实例配置、公开 WS 入口、Redis 租约和首次切换流程见 [game-server 多实例](game-server多实例.md)。

nginx、域名和证书由第三方平台维护。容器内使用 pm2-runtime，服务端运行编译后的 CJS。client-web 自动多进程，共用 4000。logServer 不需要业务配置和凭证。

Docker 默认始终使用线上模式：NODE_ENV=production、GOGAME_ENV=prod、IS_DEV=0，生产配置的钱包模式为 online。镜像标签统一为 gogame-node:production，不使用开发内存钱包或 local 模式。

**无需复制或创建 .env。** 配置分为两处：

| 文件 | 修改内容 |
| --- | --- |
| [compose.yaml](../compose.yaml) | 宿主机挂载路径、端口映射、镜像 tag、Node/PM2 构建版本 |
| 宿主机生产目录下的 ecosystem.config.cjs | 四个服务全部业务配置、后端地址、凭证、公开 URL、worker 数 |

源码配置主体是 [ecosystem.config.ts](../ecosystem.config.ts)，根目录 `ecosystem.config.cjs` 仅为 PM2 兼容入口。构建导出独立的生产 `ecosystem.config.cjs`，线上仍挂载该文件。不能拿源码配置或薄入口覆盖生产配置：生产服务从实际包的 `src/boot.jsc` 或 `src/boot.js` 启动，不依赖 TypeScript 源文件。

## 1. 网络与端口

```text
浏览器 → 第三方平台 nginx
           ├─ 大厅入口 → Docker主机:11042 → hall:11042
           ├─ 资源入口 → Docker主机:4000  → client-web:4000
           ├─ WS入口A  → Docker主机:11045 → game-server-1:11045
           ├─ WS入口B  → Docker主机:11046 → game-server-2:11045
           ├─ WS入口C  → Docker主机:11047 → game-server-3:11045
           └─ WS入口D  → Docker主机:11048 → game-server-4:11045

hall → game-server-1～4:11045（WS）、match:11040（HTTP）
match → 全场协调，不同比赛桌分配到 game-server-1～4:11045（WS）
web-api → Docker 主机内网:10040 → match:11040
Node → 既有 data-center、lottery、Redis
业务进程 → ws://logServer:9703（仅 Compose 网络，不发布宿主机端口）
```

默认端口写在 Compose 各服务 ports，例如 `0.0.0.0:11042:11042`。第一个地址是宿主机绑定网卡，中间是宿主机端口，最后是容器内部端口。可将 0.0.0.0 改为平台可达的内网网卡，或修改宿主机端口避免占用。不要随意改最后的内部端口，否则需同步服务配置、内部连接和健康检查。

第三方平台需要 Docker 主机可达 IP、大厅与资源端口、四个 WS 映射端口。公开域名和端口与后端独立。同一游戏公开入口按是否升级协议转发：WS 走 11045～11048，普通 HTTP 继续走各实例原端口 11041、11142、11143、11144。

## 2. 实际挂载目录

compose.yaml 的 x-node.volumes 配置公共代码与配置挂载。只有 client-web 挂载静态资源，logServer 使用独立的日志卷。

```text
/opt/gogame/production/logServer           → /Server/logServer
/opt/gogame/production/hall                 → /Server/hall
/opt/gogame/production/match                → /Server/match
/opt/gogame/production/client-web           → /Server/client-web
/opt/gogame/production/game-server          → /Server/game-server
/opt/gogame/production/shared               → /Server/shared
/opt/gogame/production/ecosystem.config.cjs  → /Server/ecosystem.config.cjs
/opt/gogame/static                          → /Server/static（仅 client-web）
```

修改生产包位置时，统一替换 source 的 /opt/gogame/production 前缀。资源路径在 client-web 的 source 中单独配置。hall 默认通过 client-web:4000 加载模板并转发资源。跨主机部署在生产 CJS 的 services.hall.client_web 填写可达的内网地址。

挂载为只读，容器读取宿主机发布的文件。不要整体挂载 `/Server`：`/Server/node_modules` 由镜像提供，不由宿主机覆盖。目录内必须是配套编译后的生产包；缺少挂载源直接报错，不会创建空目录冒充代码/配置。运行账号 UID 10001 需要读取文件和遍历目录。

日志容器复用 logServer、shared 和 ecosystem.config.cjs 挂载，另外使用可写的 Compose 命名卷 `logs`，挂在 `/Server/logs`（与 `/Server/logServer` 同级）。重建容器不删除日志；备份此卷，勿使用 `docker compose down -v` 删除它。

## 3. 首次构建和导出

宿主机准备 Docker Engine / Docker Desktop Linux 容器模式与 Compose V2，不必安装 Node、PM2。镜像为 Ubuntu 24.04，构建和运行共用 Node 24.14.1，工作目录 /Server。

构建版本在 compose.yaml 的 build.args 中直接设置：NODE_VERSION 默认 24.14.1。Dockerfile 下载官方 Node 安装包并校验 SHA256，构建生产包后按锁文件安装 Linux 生产依赖，包括提供 `pm2-runtime` 的 PM2。

游戏 WebSocket 使用 uWebSockets.js v20.72.0 的官方预编译包，依赖固定在 GitHub 提交 SHA，支持当前 Node.js 24。上游提供 Linux glibc amd64/arm64、macOS x64/arm64、Windows x64 的二进制；本镜像使用 Ubuntu glibc。构建时保留 `.npmrc`、`package.json` 与 `package-lock.json`；项目仅允许根依赖声明的固定 URL。升级必须重新构建镜像安装这份依赖，不能只替换挂载文件。

在源仓库根目录执行：

```sh
docker compose config --quiet
docker compose build hall
```

Docker 默认构建 JSC 字节码，静态资源单独发布。需要纯 JS 包时用 `docker compose build --build-arg GOGAME_SERVER_FORMAT=js hall`。容器从 `ecosystem.config.cjs` 启动，按挂载包的 `shared/cjs-manifest.json` 选择 JS 或 JSC 入口。JSC 要求构建与运行的 Node.js、V8、操作系统及 CPU 架构一致。使用同一发行版本的镜像与生产包。

健康检查、导出和部署验证统一通过 `/usr/local/bin/gogame-tool` 执行。构建阶段把工具单独编译到 `dist/docker-tools/`，镜像将它们安装到 `/usr/local/lib/gogame/`，不纳入应用生产包。命令根据镜像自带工具的 `.js` 或 `.jsc` 文件选择执行格式，与宿主机挂载的服务格式无关。

五类服务复用镜像 `gogame-node:production`。首次导出到空的宿主机目录（使用 Linux 示例路径）：

```sh
sudo mkdir -p /opt/gogame/production
docker run --rm --user 0 --entrypoint /usr/local/bin/gogame-tool \
  --mount type=bind,source=/opt/gogame/production,target=/export \
  gogame-node:production export-production
```

导出辅助容器完成即退出，不连接业务后端、不运行 PM2，只导出应用生产包，不复制 `node_modules` 或镜像中的 Docker 工具。非空目录拒绝导出，已有线上生产包不要覆盖。修改了挂载路径或镜像 tag 时同步替换命令。Windows 使用 PowerShell 创建实际宿主机目录，并将 `--mount` 的 source 替换为它的绝对路径。

## 4. 直接编辑集中配置

编辑宿主机 `/opt/gogame/production/ecosystem.config.cjs`。例如 Linux：

```sh
sudo vi /opt/gogame/production/ecosystem.config.cjs
```

直接编辑导出的 CJS 配置值。Compose 自动传入运行模式、Docker 开关和实例数量，PM2 自动传递配置快照。业务地址、凭证和公开 URL 都由这份 CJS 提供。

### 公共后端

将 common 对象按实际环境填写，例如：

```js
const common = {
  data_center_service: 'go-datacenter',
  data_center_token: '实际data-center业务存储凭证',
  redis: {
    host: ['172.21.211.214:6379'],
    user: '',
    pwd: '实际Redis密码',
  },
  lottery_service: 'go-lottery',
  log: '',
};
```

IP 为示例，按真实后端修改。data-center 和 lottery 通过共享 Redis 发现，默认注册名为 `go-datacenter` 和 `go-lottery`。data-center 每条 gRPC 客户端连接随机选一个注册节点，租约消失后重新选择。CJS 的 `data_center_token` 与新版 Go data-center 的 `config.yaml` 顶层 `gogame_storage_token` 保持一致。默认 lottery 发现要求一个有效地址。按代理分配资金节点时使用既有 `lottery.nodes/agents` 路由。Redis 无密码时填空字符串。

后端在 Docker 宿主机时可用 host.docker.internal:端口；后端要监听容器可达网卡。容器内的 127.0.0.1 指自己，不能访问其他容器或宿主机。Docker 下 `game_server`、`hundred_server` 和各节点 `address` 使用游戏容器的 11045；hall 的 `game_http_server` 是 `game-server-1:11041`（开发战绩查询），`match_server` 是 `match:11040`，通常不用修改。

### 第三方平台公开地址

修改 publicProduction：

```js
const publicProduction = {
  hall_url: 'https://平台大厅域名',
  client_url: 'https://平台游戏资源域名:8444',
  game_ws_url: 'wss://平台游戏连接域名:8445',
  hundred_ws_url: 'wss://平台游戏连接域名:8445/hundred',
};
```

可用同一个域名不同端口，按平台提供的完整 URL 填写。hall/client URL 不带页面、版本目录或查询参数；WS 使用独立 /hundred 路径区分第二条连接。平台负责 HTTPS/WSS 终止、路径和 WebSocket 升级转发，Node 内部仍是 HTTP/WS。

### 比赛凭证与 worker

集中配置中填写同一个比赛签名密钥：

```js
const matchControlSecret = '实际随机比赛签名密钥';
```

它同时用于 game-server 和 match。`services.match.admin_token` 与 gogames 的 `web-api/config.yaml` 中 `match_admin_token` 一致。Match 在 Redis 注册 `services.match.registry_addr` 和 `services.match.registry_port`，供 web-api 发现。Docker 默认注册并映射宿主机 `10040` 到容器内 `11040`。`registry_addr` 应填写 web-api 实际可达的内网地址，例如 `172.21.211.219`。如有外层转发，需将注册的地址和端口转发到 Match。

services['client-web'].client_web_workers 可直接填 4 或 'auto'（auto 最多 4 个），填 1 为单进程。PM2 只管理一个 fork 主进程，不再额外 scale。保留 game-server.finance 的完整现金玩法覆盖和 production 在线钱包配置。

四服务监听地址在 services 中，容器间通信需使用 0.0.0.0。配置文件含真实凭证后，不要提交到仓库或公开分发。

## 5. 启动

### game-server 按桌分配

Compose 默认启动 `game-server-1` 到 `game-server-4`。容器内部的 `server_port`（HTTP）均为 11041，`game_ws_port`（WS）均为 11045；宿主机映射见第 1 节。集中配置默认公开端口为 8445～8448。

普通棋牌房间池（roomType 19/24/25/26/27/28/30/31/32）使用 Redis 动态目录和全局原子 roomIndex 高水位。同桌玩家和重连拿到原桌主地址，新桌在可接收实例间分配。单场比赛可跨实例分桌，match 全场统一检查点和时钟。百人游戏按代理固定实例，同代理同游戏同玩法只有一个房间。四个实例的 /hundred 路径都由平台转发到各自后端。

首次从旧单实例或固定槽位版切换需维护排空。切换后支持在线增容及排空缩容。增容、排空 API、Redis 数据生命周期和迁桌细节见 [game-server 多实例](game-server多实例.md)。配套 `compose.scale-out.yaml` 可在线增加第五实例，新增 WS 入口仍由第三方平台配置。


完成挂载目录和集中配置后，在源仓库根目录执行：

```sh
docker compose up -d --no-build --wait --wait-timeout 180
docker compose ps
docker compose logs -f --tail=100 hall
```

Compose 先启动 logServer（PM2 应用 `gogame-logServer`），用 WebSocket 握手检查就绪；通过后启动游戏服和 client-web。match 等待所有游戏服，hall 等待游戏服和 match。日志服务仅在内部网络接收连接，不要添加 ports 或配 nginx 公网转发。容器内 pm2-runtime 前台托管应用，不需要 pm2 save/startup。unhealthy 标记本身不自动重建容器。

需要排查部署包的文件变化时，可在 Compose 对应服务的 `environment` 设置 `GOGAME_IMPORT_WATCH_ROOT: /Server/shared`。默认不开启；开启后只记录 `shared/` 清单中 JS／JSC 模块的变化，忽略 `static/`，不会重启或重新加载模块。

首次部署需检查已有进程是否占用映射端口；在实际部署机验证 `docker compose config`、镜像构建和启动。

## 6. 验证和第三方对接

```sh
docker compose exec logServer /usr/local/bin/gogame-tool healthcheck logServer
docker compose exec logServer ls -lh /Server/logs
docker compose logs --tail=100 game-server-1 game-server-2 game-server-3 game-server-4
docker compose logs --tail=100 match
docker compose logs --tail=100 client-web
docker compose exec hall /usr/local/bin/gogame-tool healthcheck hall
docker compose exec game-server-1 /usr/local/bin/gogame-tool healthcheck game-server

docker compose exec hall /usr/local/bin/gogame-tool validate-deployment /Server

docker compose port game-server-1 11045  # 宿主机 11045
docker compose port game-server-2 11045  # 宿主机 11046
docker compose port game-server-3 11045  # 宿主机 11047
docker compose port game-server-4 11045  # 宿主机 11048

curl -fsS http://127.0.0.1:11042/health
curl -fsS http://127.0.0.1:10040/health
curl -fsS http://127.0.0.1:11041/
curl -fsS http://127.0.0.1:11142/
curl -fsS http://127.0.0.1:11143/
curl -fsS http://127.0.0.1:11144/
curl -I http://127.0.0.1:4000/2.0.1279/
```

修改了绑定网卡或宿主机端口时同步替换检查地址。平台转发 hall 页面和 API、client-web 资源与 game-server WebSocket。比赛管理走现有 web-api 网关，match 操作接口只在内网访问。

通过真实 open-api 登录链接检查 iframe、API、两条 WS 101 握手；再验证余额、下注结算、历史、报名退赛、比赛调度及管理代理隔离。不能用 dev 凭证登录 prod，HTTP 健康也不代表真实业务验收通过。

## 7. 版本发布和配置更新

PM2 启动时从挂载文件读取业务配置和服务代码，不自动重读。除下述兼容玩法按局发布外，安排维护窗口更新受影响容器；game-server 重启前先处理现有牌局、比赛和资金责任。

从旧的 HTTP/WS 共用端口升级时，先安排维护窗口排空牌局、结清资金责任。准备配套的新版镜像与挂载包，保留线上凭证和公开 URL，更新挂载的集中配置、Compose 映射和平台 nginx 上游（提前确认新端口未占用且平台可访问）。在窗口内使用 `docker compose up -d --no-build --force-recreate --wait --wait-timeout 180` 重新创建容器；已有第三实例时也传入 `-f compose.yaml -f compose.scale-out.yaml`。随后切换平台上游并验证原 HTTP 与所有实例的 `/`、`/hundred` 升级。仅运行 `docker compose restart` 不会应用新的端口映射。

新版本发布时，先构建匹配的镜像和完整生产包、保留线上配置，再在维护窗口替换宿主机上的包并重新创建受影响容器。各容器挂载同一份 `shared`；共享代码和生产包内的日志模块都应使用同一版本。只重建镜像不会替换宿主机挂载的代码。

### 使用部署脚本更新完整 Docker 包

源码已同步到 `/root/games/go/game-server` 后，在确认维护窗口并处理完正在进行的牌局、比赛和资金责任后运行：

```sh
bash scripts/deploy-docker.sh --confirm-maintenance --format jsc
```

脚本先 `git pull --ff-only`、构建并导出到 `/opt/gogame/production.next.*` 暂存目录，验证清单和 hall/game-server/match 入口，复制现有的线上 `ecosystem.config.cjs`，并将旧配置中的 Match 容器监听端口 `10040` 迁移为 Compose 使用的 `11040`。全部通过后才进入停服切换阶段。

切换时运行 `docker compose down --remove-orphans` 清理本 Compose 项目容器，不删除命名卷；同时清理由检查过镜像和 Compose service 标签的已停止哈希前缀孤儿容器。随后替换生产目录并重建容器。Compose 的容器健康检查和本机 hall/Match HTTP health 通过后脚本成功结束。脚本不运行公网 WebSocket 验收器，避免外部探测等待触发错误回滚。

切换后若重建或本地健康检查失败，脚本会把新包移到 `.failed.<时间戳>`，恢复旧生产目录并尝试启动旧包。成功更新后旧包保留在 `/opt/gogame/production.backup.<时间戳>`；不要删除它，直到新版本业务验证完成。若同名残留容器无法确认归属，脚本会停止并保留当前生产包供人工检查。更新后再单独运行 `gogame-tool validate-deployment /Server` 做公网路径与 WebSocket 验收。纯 JS 包可将格式参数改成 `js`。

兼容的服务与游戏业务按[部署文档的版本切换流程](部署文档.md#兼容玩法按局发布)发布。首次启用时，在 `hall`、`client-web`、`match` 和所有 `game-server-*`（含扩容实例）的 Compose 配置中只读挂载同一个版本目录，如 `/opt/gogame/releases:/Server/releases:ro`，并设置 `environment.GOGAME_GAME_RELEASES: /Server/releases`。UID 10001 必须可读。首次更新容器后，上传完整新版本并在宿主机原子替换 `active` 即可；不覆盖容器中的启动包。

## 8. 常见问题

| 现象 | 检查 |
| --- | --- |
| 挂载源不存在 | 核对生产包是否完整（含 logServer），以及 client-web 的独立静态资源路径 |
| Permission denied | UID 10001 能否读取文件、遍历目录 |
| 平台 502 | 平台到本方端口的网络、监听网卡、容器健康和日志 |
| 后端不可达 | common 地址、凭证，127.0.0.1 是否误指容器自己 |
| iframe/WS 错地址 | 挂载文件 publicProduction，旧进程是否仍用旧快照 |
| 配置改了没生效 | 是否改的是挂载文件，是否按维护流程重新加载 |
