# Docker Compose 部署：四个 Node 服务，集中配置，无需 .env

第一次部署可以按 [线上 Docker 配置 Demo](线上Docker配置Demo.md) 配置镜像、端口、网关和生产凭证。

多实例配置、公开 WS 入口、Redis 租约和首次切换流程见 [game-server 多实例](game-server多实例.md)。当前四类服务共七个容器，四个 game-server 容器各运行一个游戏进程。

本项目部署 hall、match、client-web 和四个 game-server 实例。nginx、域名和证书由第三方平台维护。容器内使用 pm2-runtime，服务端运行编译后的 CJS。client-web 自动多进程，共用 4000。

Docker 默认始终使用线上模式：NODE_ENV=production、GOGAME_ENV=prod、IS_DEV=0，生产配置的钱包模式为 online。镜像标签统一为 gogame-node:production，不使用开发内存钱包或 local 模式。

**无需复制或创建 .env。** 配置分为两处：

| 文件 | 修改内容 |
| --- | --- |
| [compose.yaml](../compose.yaml) | 宿主机挂载路径、端口映射、镜像 tag、Node/PM2 构建版本 |
| 宿主机生产目录下的 ecosystem.config.cjs | 四个服务全部业务配置、后端地址、凭证、公开 URL、worker 数 |

源码配置主体是 [ecosystem.config.cts](../ecosystem.config.cts)，根目录 ecosystem.config.cjs 仅作为 PM2 兼容入口。构建导出独立的生产 ecosystem.config.cjs，线上仍挂载该 .cjs 文件。不能拿源码配置/薄入口覆盖生产配置：源码入口是 boot.ts，生产入口应为 boot.cjs，且生产不依赖 .cts。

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
web-api → Docker 主机内网:11040 → match:11040
Node → 既有 data-center、lottery、Redis
```

默认端口写在 Compose 各服务 ports，例如 `0.0.0.0:11042:11042`。第一个地址是宿主机绑定网卡，中间是宿主机端口，最后是容器内部端口。可将 0.0.0.0 改为平台可达的内网网卡，或修改宿主机端口避免占用。不要随意改最后的内部端口，否则需同步服务配置、内部连接和健康检查。

第三方平台需要 Docker 主机可达 IP、大厅与资源端口、四个 WS 映射端口。公开域名和端口与后端独立。同一游戏公开入口按是否升级协议转发：WS 走 11045～11048，普通 HTTP 继续走各实例原端口 11041、11142、11143、11144。

## 2. 实际挂载目录

compose.yaml 的 x-node.volumes 已配置七项挂载，四个服务共同继承，默认：

```text
/opt/gogame/production/hall                 → /Server/hall
/opt/gogame/production/match                → /Server/match
/opt/gogame/production/client-web           → /Server/client-web
/opt/gogame/production/game-server          → /Server/game-server
/opt/gogame/production/shared               → /Server/shared
/opt/gogame/production/static               → /Server/static
/opt/gogame/production/ecosystem.config.cjs  → /Server/ecosystem.config.cjs
```

修改宿主机部署位置时，统一替换七个 source 的 `/opt/gogame/production` 前缀。Windows Docker Desktop 使用实际可共享的绝对路径，例如 `D:/deploy/gogame`。

挂载为只读，容器读取宿主机发布的文件。没有整体挂载 /Server，镜像中 /Server/node_modules 不会被宿主机目录覆盖。目录内必须是配套编译后的生产包；缺少挂载源直接报错，不会创建空目录冒充代码/配置。运行账号 UID 10001 需要读取文件和遍历目录。

## 3. 首次构建和导出

宿主机准备 Docker Engine / Docker Desktop Linux 容器模式与 Compose V2，不必安装 Node、PM2。镜像为 Ubuntu 24.04，构建和运行共用 Node 24.14.1，工作目录 /Server。

构建版本在 compose.yaml 的 build.args 中直接设置：NODE_VERSION 默认 24.14.1，PM2_VERSION 默认 6；正式发布可固定已验证的精确 PM2 版本。Dockerfile 下载官方 Node 安装包并校验 SHA256，构建 CJS 生产包后安装 Linux 生产依赖。

游戏 WebSocket 使用 uWebSockets.js v20.72.0 的官方预编译包，依赖固定在 GitHub 提交 SHA，支持当前 Node.js 24。上游提供 Linux glibc amd64/arm64、macOS x64/arm64、Windows x64 的二进制；本镜像使用 Ubuntu glibc。构建时保留 `.npmrc`、`package.json` 与 `package-lock.json`；项目仅允许根依赖声明的固定 URL。升级必须重新构建镜像安装这份依赖，不能只替换挂载文件。

在源仓库根目录执行：

```sh
docker compose config --quiet
docker compose build hall
```

四服务复用镜像 `gogame-node:production`。首次导出到空的宿主机目录（使用 Linux 示例路径）：

```sh
sudo mkdir -p /opt/gogame/production
docker run --rm --user 0 --entrypoint node \
  --mount type=bind,source=/opt/gogame/production,target=/export \
  gogame-node:production /usr/local/lib/gogame-export.cjs
```

导出辅助容器完成即退出，不连接业务后端、不运行 PM2、不复制 node_modules。非空目录拒绝导出，已有线上生产包不要覆盖。修改了挂载路径或镜像 tag 时同步替换命令。Windows 使用 PowerShell 创建实际宿主机目录，并将 `--mount` 的 source 替换为它的绝对路径。

## 4. 直接编辑集中配置

编辑宿主机 `/opt/gogame/production/ecosystem.config.cjs`。例如 Linux：

```sh
sudo vi /opt/gogame/production/ecosystem.config.cjs
```

文件中 `process.env.变量 || 默认值` 保留可选环境变量覆盖能力；不使用环境变量时，直接修改 `||` 右侧的值。Compose 只传运行模式和 Docker 开关，不再注入业务地址/凭证，挂载配置不会被 .env 覆盖。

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
  lottery: '实际lottery主机:实际端口',
  log: '',
};
```

IP 为示例，按真实后端修改。data-center 地址通过同一套 Redis 的 `/grpc/registry/go-datacenter/go-datacenter-*` 发现。更新旧部署时清除固定地址 `data_center` 和环境变量 `GOGAME_DATA_CENTER_ADDRESS`。data-center 存储凭证仍需匹配后端。Redis 无密码时填空字符串。lottery 也支持既有 nodes/agents 路由对象。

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

它同时用于 game-server 和 match。services.match.admin_token 使用与 gogames/web-api 的 GOGAME_ADMIN_TOKEN 一致的服务间凭证。web-api 的 GOGAME_MATCH_INTERNAL_URL 指向内网 match:11040，然后通过 NewAdminclient 的平台登录进入比赛管理。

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

不需要复制或加载环境配置文件。game-server 健康后启动 match，hall 等待这两项，client-web 独立启动。容器内 pm2-runtime 前台托管应用，不需要 pm2 save/startup。unhealthy 标记本身不自动重建容器。

首次部署需检查已有进程是否占用映射端口；在实际部署机验证 `docker compose config`、镜像构建和启动。

## 6. 验证和第三方对接

```sh
docker compose logs --tail=100 game-server-1 game-server-2 game-server-3 game-server-4
docker compose logs --tail=100 match
docker compose logs --tail=100 client-web
docker compose exec hall node /usr/local/lib/gogame-healthcheck.cjs hall
docker compose exec game-server-1 node /usr/local/lib/gogame-healthcheck.cjs game-server

docker compose exec hall node /usr/local/lib/gogame-validate.cjs /Server

docker compose port game-server-1 11045  # 宿主机 11045
docker compose port game-server-2 11045  # 宿主机 11046
docker compose port game-server-3 11045  # 宿主机 11047
docker compose port game-server-4 11045  # 宿主机 11048

curl -fsS http://127.0.0.1:11042/health
curl -fsS http://127.0.0.1:11040/health
curl -fsS http://127.0.0.1:11041/
curl -fsS http://127.0.0.1:11142/
curl -fsS http://127.0.0.1:11143/
curl -fsS http://127.0.0.1:11144/
curl -I http://127.0.0.1:4000/2.0.1279/
```

修改了绑定网卡或宿主机端口时同步替换检查地址。平台转发 hall 页面和 API、client-web 资源与 game-server WebSocket。比赛管理走现有 web-api 网关，match 操作接口只在内网访问。

通过真实 open-api 登录链接检查 iframe、API、两条 WS 101 握手；再验证余额、下注结算、历史、报名退赛、比赛调度及管理代理隔离。不能用 dev 凭证登录 prod，HTTP 健康也不代表真实业务验收通过。

## 7. 配置更新和热更新

业务配置由 PM2 在启动时从挂载文件生成快照；修改集中配置不会自动热生效。安排维护窗口更新受影响进程/容器，game-server 重启会影响连接和进程内房间/比赛状态，不能当作普通业务热更新。

从旧的 HTTP/WS 共用端口升级时，先安排维护窗口排空牌局、结清资金责任。准备配套的新版镜像与挂载包，保留线上凭证和公开 URL，更新挂载的集中配置、Compose 映射和平台 nginx 上游（提前确认新端口未占用且平台可访问）。在窗口内使用 `docker compose up -d --no-build --force-recreate --wait --wait-timeout 180` 重新创建容器；已有第三实例时也传入 `-f compose.yaml -f compose.scale-out.yaml`。随后切换平台上游并验证原 HTTP 与所有实例的 `/`、`/hundred` 升级。仅替换热加载文件或运行 `docker compose restart` 不会应用新的端口映射。

已有业务模块的 CJS 可在宿主机备份后原子替换，利用原有 watcher，不需重启容器：

```sh
cp dist/production/hall/src/rooms.cjs /opt/gogame/production/hall/src/rooms.cjs.pending
mv /opt/gogame/production/hall/src/rooms.cjs.pending /opt/gogame/production/hall/src/rooms.cjs
docker compose logs --tail=50 hall
```

四容器都挂载同一份 shared，对应业务更新会被各自观察。新增模块、加载器/清单、依赖或不兼容多文件变更需单独规划；镜像依赖和宿主机 CJS 包必须配套。挂载只读，不从容器内向这些路径写文件。只重建镜像不会替换挂载目录中的旧代码。

## 8. 常见问题

| 现象 | 检查 |
| --- | --- |
| 挂载源不存在 | 七个 source 是否正确，是否先导出编译生产包 |
| Permission denied | UID 10001 能否读取文件、遍历目录 |
| 平台 502 | 平台到本方端口的网络、监听网卡、容器健康和日志 |
| 后端不可达 | common 地址、凭证，127.0.0.1 是否误指容器自己 |
| iframe/WS 错地址 | 挂载文件 publicProduction，旧进程是否仍用旧快照 |
| 配置改了没生效 | 是否改的是挂载文件，是否按维护流程重新加载 |
