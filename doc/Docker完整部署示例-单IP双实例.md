# Docker 完整部署示例：单 IP、四个游戏实例

以当前源码为准。Linux 宿主机、第三方平台 nginx、八个 Node 容器（含一个内部日志服务）。镜像使用 Ubuntu 24.04 和 Node.js 24.14.1，容器内 pm2-runtime 启动 CJS。无需宿主机安装 Node/PM2，无需 .env。

## 1. 示例地址

| 项目 | 本例值 | 需要替换什么 |
| --- | --- | --- |
| 平台公开 IP | 172.21.211.219 | 浏览器实际能访问的平台 IP；也可换成同一个域名 |
| Docker 宿主机 IP | 172.21.211.216 | 第三方平台能连通的本方服务器地址 |
| 既有后端 IP | 172.21.211.214 | 实际 data-center、Redis、lottery 地址 |
| data-center 注册名 | go-datacenter | 通过共享 Redis 查询实例的 gRPC 地址 |
| lottery 注册名 | go-lottery | 通过共享 Redis 查询唯一资金节点 |
| Redis | 172.21.211.214:6379 | 所有服务共用同一 Redis，填写实际用户和密码 |
| 源码位置 | /opt/gogame/source | 当前完整源码，含 Dockerfile、docker/、package-lock.json 和 .npmrc |
| 生产挂载位置 | /opt/gogame/production | 从镜像导出的编译产物和线上配置 |
| 静态资源位置 | /opt/gogame/static | 单独发布，仅挂载给 hall |

后端由既有部署提供。Compose 默认启动 logServer、hall、match、slots 和四个 game-server，不新建 nginx、Redis、data-center 或 lottery。配套后端协议、房间配置、资金游戏映射和表结构须先发布。这里是首次部署步骤，旧版本有活动房间时先按维护流程结清，不能直接覆盖运行目录。

本例公开入口使用 HTTP/WS，适用于单 IP 内网测试；**容器仍是 prod/online 模式，连接真实后端，不是开发内存钱包**。正式公开部署由平台提供 HTTPS/WSS，配置替换见第 10 节。

## 2. 给第三方平台的转发对应表

| 浏览器/平台入口 | 平台固定转发目标 | 用途 |
| --- | --- | --- |
| http://172.21.211.219:10031 | http://172.21.211.216:11042 | hall 页面、游戏资源、大厅 API 和 /health |
| 同一入口 POST /web-api/、/game-api/ | http://172.21.211.216:9748 | slots 电子业务 |
| ws://172.21.211.219:10033/ 和 /hundred | http://172.21.211.216:11045/ 和 /hundred | game-server-1 |
| ws://172.21.211.219:10034/ 和 /hundred | http://172.21.211.216:11046/ 和 /hundred | game-server-2 |
| ws://172.21.211.219:10035/ 和 /hundred | http://172.21.211.216:11047/ 和 /hundred | game-server-3 |
| ws://172.21.211.219:10036/ 和 /hundred | http://172.21.211.216:11048/ 和 /hundred | game-server-4 |
| http://172.21.211.219:10033/ | http://172.21.211.216:11041/ | game-server-1 普通 HTTP（未升级） |
| http://172.21.211.219:10034/ | http://172.21.211.216:11142/ | game-server-2 普通 HTTP（未升级） |
| http://172.21.211.219:10035/ | http://172.21.211.216:11143/ | game-server-3 普通 HTTP（未升级） |
| http://172.21.211.219:10036/ | http://172.21.211.216:11144/ | game-server-4 普通 HTTP（未升级） |
| http://172.21.211.219:10039/health | http://172.21.211.216:10040/health | match 健康检查 |
| http://172.21.211.219:10040 | http://172.21.211.216:10040 | web-api 内网访问 Match，保留路径 |

平台保留含端口的 Host、路径和查询参数。电子请求直接交给 slots，页面与 `/2.0.1279/` 等资源交给 hall。平台不直接读 static。

平台保持 WebSocket Upgrade、Connection 和长连接，公开端口 10033～10036 各自固定一个实例。四个端口的 /hundred 都转发到对应实例。match 的 `/internal/v1/tournament` 只供内网 hall 调用。10039 只转发健康检查，10040 仅允许内网 web-api 访问。

本例沿用 [单实例测试模板](deploy/nginx-test.conf) 的大厅入口 10031。四个游戏端口的分流可参考 [多实例模板](deploy/gogame-10030-10036.conf)，该模板将 10031 留给后台，大厅用 10030；套用时要同步调整大厅监听端口、公开地址和上游 IP。表中的 Match 转发需由平台另配。

平台 IP 与 Docker 宿主机也可以是同一台；此时只需把转发目标 IP 换成同一地址，不改业务结构。跨机器时平台访问的是宿主机端口，不是 Docker 服务名。

本例将 `compose.yaml` 的 `services.slots.ports` 改为 `["172.21.211.216:9748:9748"]`，只允许平台访问 9748。同机 nginx 可以保留默认映射并将电子上游设为 `127.0.0.1:9748`。

## 3. 准备源码和 Docker

将当前完整源码放到 Linux 的 `/opt/gogame/source`。以下命令均在这台 Linux 服务器执行，使用 Bash：

```bash
cd /opt/gogame/source
docker version
docker compose version
docker compose config --quiet
```

Docker Engine 必须已运行。使用 Compose V2，第五实例扩容文件的 `!override` 要求 Compose 2.24.4 或更新版本，参见 [Docker 官方合并说明](https://docs.docker.com/reference/compose-file/merge/#replace-value)。

除上面的电子服务绑定地址外，默认 [compose.yaml](../compose.yaml) 已对应本例的后端端口和挂载。将同一版本的 `hall/`、`client/`（含 `2.0.1279/` 和 `slots/`）和 `avator/` 放到 `/opt/gogame/static/` 下，确保 UID 10001 可读。镜像导出不包含静态资源；下文资源版本按实际目录替换。

## 4. 构建镜像并导出 CJS 包

```bash
cd /opt/gogame/source
docker compose build hall
```

所有容器共用 `gogame-node:production` 镜像，构建一次即可。Dockerfile 内自动安装依赖并执行生产编译。

首次导出到空目录：

```bash
sudo mkdir -p /opt/gogame/production

docker run --rm --user 0 --entrypoint /usr/local/bin/gogame-tool \
  --mount type=bind,source=/opt/gogame/production,target=/export \
  gogame-node:production export-production

sudo chown -R 10001:10001 /opt/gogame/production
```

导出辅助容器完成后立即退出，不启动任何业务。非空目标目录会拒绝导出，防止覆盖已有配置。`node_modules` 和 `/usr/local/lib/gogame/` 中的 Docker 工具保留在镜像中，不复制到宿主机。默认服务端产物为 JSC。用 `docker compose build --build-arg GOGAME_SERVER_FORMAT=js hall` 可构建纯 JS 包，实际启动格式由挂载包的 `shared/cjs-manifest.json` 决定，与镜像内的工具格式无关。static 浏览器文件保持原格式。源码配置主体是 ecosystem.config.ts；线上只编辑构建生成的独立 ecosystem.config.cjs，不能用源码薄入口覆盖它。

默认 JSC 构建的目录关系（纯 JS 包的服务入口为 `boot.js`）：

```text
/opt/gogame/source/                    构建源码与 compose.yaml
/opt/gogame/production/
  ecosystem.config.cjs                线上唯一业务配置
  logServer/src/boot.jsc
  hall/src/boot.jsc
  match/src/boot.jsc
  slots/src/boot.jsc
  game-server/src/boot.jsc
  shared/                             公共模块和加载运行时
/opt/gogame/static/                   独立发布的游戏、大厅和头像资源
```

## 5. 填写线上配置

编辑**导出后的文件**：

```bash
sudo vi /opt/gogame/production/ecosystem.config.cjs
```

只替换下列配置块/字段，保留其余 app、configuration、gameServers 等生成逻辑。不要用源码版本覆盖它：产物已关闭 development profile，并按实际部署包选择 PM2 入口。

### 公共依赖

替换 common 对象，示例中的地址和凭证按真实环境填写：

```js
const common = {
  // 共享 Redis 动态目录，支持发现其他实例。
  game_server_directory: docker,
  // 上一版固定槽位数；首次新部署保留 2 即可，不清理房号高水位。
  game_server_legacy_index_count: 2,

  // 既有 data-center 的 Redis 注册名。
  data_center_service: 'go-datacenter',
  // 必须和 data-center 服务端配置的业务存储凭证一致。
  data_center_token: '填写实际data-center凭证',

  // 所有容器共用同一个 Redis，不能每实例独立一套。
  redis: {
    host: ['172.21.211.214:6379'],
    user: '', // 没启用 ACL 用户时留空。
    pwd: '填写实际Redis密码', // Redis 确实无密码时才填空字符串。
  },

  // 既有 lottery 的 Redis 注册名。
  lottery_service: 'go-lottery',
  log: '',
};
```

同机后端可写 `host.docker.internal:实际端口`；容器中的 127.0.0.1 仅代表当前容器。需要同时确认后端监听的网卡允许容器访问。

### 平台公开地址

替换 publicProduction：

```js
const publicProduction = {
  // 大厅、游戏 iframe、资源和电子 API 共用此根地址，不带页面、版本目录或查询参数。
  hall_url: 'http://172.21.211.219:10031',
  // 第一实例主连接，其余实例自动使用 10034～10036。
  game_ws_url: 'ws://172.21.211.219:10033',
  // 第一实例辅助连接，其余实例对应各自端口的 /hundred。
  hundred_ws_url: 'ws://172.21.211.219:10033/hundred',
};
```

默认 gameServerCount 在 Docker 中是 4。生成的内部、公开地址如下：

| 实例 | Docker 内网 WS | 浏览器主连接 | 浏览器辅助连接 |
| --- | --- | --- | --- |
| game-server-1 | game-server-1:11045 | ws://172.21.211.219:10033 | ws://172.21.211.219:10033/hundred |
| game-server-2 | game-server-2:11045 | ws://172.21.211.219:10034 | ws://172.21.211.219:10034/hundred |
| game-server-3 | game-server-3:11045 | ws://172.21.211.219:10035 | ws://172.21.211.219:10035/hundred |
| game-server-4 | game-server-4:11045 | ws://172.21.211.219:10036 | ws://172.21.211.219:10036/hundred |

四个游戏容器内部都监听 HTTP 11041、WS 11045，网络命名空间独立。宿主机 WS 端口为 11045～11048，公开端口仍为 10033～10036。

### 比赛密钥和管理凭证

生成两个不同随机值，分别填入下面两个位置：

```bash
docker run --rm --entrypoint node gogame-node:production \
  -e 'const c=require("node:crypto"); console.log("MATCH_CONTROL_SECRET="+c.randomBytes(32).toString("hex")); console.log("ADMIN_TOKEN="+c.randomBytes(32).toString("hex"));'
```

比赛签名密钥在整个配置文件中只定义一次，game-server 和 match 自动共用：

```js
const matchControlSecret = '填入上面生成的MATCH_CONTROL_SECRET';
```

在现有 services.match 中只修改管理字段，其他字段保留：

```js
admin_token: '填入另一个独立的ADMIN_TOKEN',
admin_agents: [],
tournament_scheduler: true,
```

需要代理管理员时再填 `admin_agents: [{ agent_id: 实际代理ID, token: '独立代理管理凭证' }]`，不能使用玩家 token 或复用平台管理凭证。

生产 hall 不配置电子上游，slots 独立运行。生产默认关闭新付费局，开放条件见 [slots 接入说明](../slots/docs/slots.md)。game-server 每实例保持一个 fork 进程，不通过 PM2 instances 复制桌主。

保存后设置配置权限并检查可解析性：

```bash
sudo chown 10001:10001 /opt/gogame/production/ecosystem.config.cjs
sudo chmod 640 /opt/gogame/production/ecosystem.config.cjs

docker compose run --rm --no-deps --entrypoint node hall \
  -e 'for(const a of require("/Server/ecosystem.config.cjs").apps){ console.log(a.name, a.script, a.env.GOGAME_ENV); }'
```

预期列出八个 app，全部 prod，首项是 `gogame-logServer`，入口是 `/Server/…/src/boot.jsc`（纯 JS 包为 `boot.js`）。此命令只解析配置，不启动业务。

## 6. 挂载在哪里设置

根目录 compose.yaml 的 `x-node.volumes` 定义公共挂载，`services.hall.volumes` 另加静态资源：

| 宿主机实际目录/文件 | 业务容器中的路径 |
| --- | --- |
| /opt/gogame/production/logServer | /Server/logServer |
| /opt/gogame/production/hall | /Server/hall |
| /opt/gogame/production/match | /Server/match |
| /opt/gogame/production/slots | /Server/slots |
| /opt/gogame/production/game-server | /Server/game-server |
| /opt/gogame/production/shared | /Server/shared |
| /opt/gogame/production/ecosystem.config.cjs | /Server/ecosystem.config.cjs |
| /opt/gogame/static | /Server/static（仅 hall） |

代码和资源挂载全部只读。容器使用镜像自带的 /Server/node_modules。修改部署位置时同步修改 bind source；资源路径只在 hall 上修改。logServer 的日志单独保存到 /Server/logs 持久卷。

## 7. 一次启动八个容器

```bash
cd /opt/gogame/source
docker compose config --quiet
docker compose up -d
docker compose ps
docker compose logs --tail=100 logServer game-server-1 game-server-2 game-server-3 game-server-4 match hall slots
```

默认启动全部八个容器。logServer 就绪后，四个游戏服和 slots 可以并行启动。match 等待四个游戏服健康，hall 等待游戏服和 match，**不等待 slots**。`up -d` 返回不代表所有服务已健康，见 [Docker 健康依赖说明](https://docs.docker.com/compose/how-tos/startup-order/)。

如果发布脚本需要等待大厅就绪，又不希望电子服务故障阻塞验收，可改为分步启动：

```bash
docker compose up -d --wait hall  # 只启动并等待 logServer、四个游戏服、match 和 hall
docker compose up -d slots        # 只启动 slots 及其依赖 logServer
```

不要对整个项目使用 `--wait` 来判断大厅是否就绪，否则命令也会等待 slots 健康。

各容器的 command 已用 `--only` 选定一个 PM2 app；ENTRYPOINT 是 pm2-runtime。不要在容器内再执行一次 pm2 start，也不用 pm2 save/startup。

`restart: unless-stopped` 用于进程退出/主机重启后的容器恢复；仅标记 unhealthy 不会自动重建容器。生产包和配置不会自动重读，更新前按维护流程处理在途牌局、比赛和资金责任。

## 8. 验证和访问

先在 Docker 宿主机检查后端：

```bash
curl -fsS http://127.0.0.1:11042/health
curl -fsS http://127.0.0.1:10040/health
curl -fsS http://127.0.0.1:11041/
curl -fsS http://127.0.0.1:11142/
curl -fsS http://127.0.0.1:11143/
curl -fsS http://127.0.0.1:11144/
curl -I http://127.0.0.1:11042/2.0.1279/

docker compose port game-server-1 11045  # 0.0.0.0:11045
docker compose port game-server-2 11045  # 0.0.0.0:11046
docker compose exec game-server-1 pm2 list
docker compose exec game-server-2 pm2 list
docker compose exec game-server-3 pm2 list
docker compose exec game-server-4 pm2 list
```

JSON 健康响应应该显示 env=prod。再核对平台公开入口：

```bash
curl -fsS http://172.21.211.219:10031/health
curl -fsS http://172.21.211.219:10039/health
curl -I http://172.21.211.219:10031/2.0.1279/
curl -fsS http://172.21.211.219:10033/
curl -fsS http://172.21.211.219:10034/

docker compose exec hall /usr/local/bin/gogame-tool validate-deployment /Server
```

最后的只读检查验证公开 hall、资源、Redis 在线目录、四个实例主 WS 和百人 WS 心跳。电子服务另从网关检查 `http://172.21.211.216:9748/health`，并在容器内检查：

```bash
docker compose exec slots /usr/local/bin/gogame-tool healthcheck slots
```

浏览器入口：

- 大厅：`http://172.21.211.219:10031`，正式玩家使用既有 open-api 发放的真实登录链接。
- 游戏资源：`http://172.21.211.219:10031/2.0.1279/`，这是资源页面，不是独立的生产登录接口。
- 比赛管理：登录现有 NewAdminclient，打开「比赛管理」并选择代理。平台网关将 `/api/auth/v1/gogame-match/*` 转给 web-api。web-api 通过 Redis 发现 Match 注册的 `172.21.211.219:10040`，`web-api/config.yaml` 的 `match_admin_token` 与 Match 的 `admin_token` 一致。

生产不能用 `token=dev` 或 `userToken=dev` 验收。真实登录后核对入房、主辅 WS、现金结算、刮刮乐票务及比赛原路退款；健康检查通过不等于资金业务已完成联调。

查看目录（使用刚才配置的管理 token）：

```bash
read -r -s -p 'Admin token: ' ADMIN_TOKEN
printf '\n'
curl -fsS -H "X-Admin-Token: $ADMIN_TOKEN" \
  http://127.0.0.1:10040/internal/v1/management/game-servers
unset ADMIN_TOKEN
```

这里是一次 shell 输入，不依赖 .env。

## 9. 后续增加第五实例

先让平台增加第五实例的固定入口 10037：

```text
ws://172.21.211.219:10037/        → 172.21.211.216:11049/
ws://172.21.211.219:10037/hundred → 172.21.211.216:11049/hundred
http://172.21.211.219:10037/      → 172.21.211.216:11145/（未升级）
```

然后执行：

```bash
cd /opt/gogame/source
docker compose -f compose.yaml -f compose.scale-out.yaml config --quiet
docker compose -f compose.yaml -f compose.scale-out.yaml up -d --no-build --no-deps game-server-5
docker compose -f compose.yaml -f compose.scale-out.yaml logs --tail=100 game-server-5
docker compose -f compose.yaml -f compose.scale-out.yaml port game-server-5 11045  # 宿主机 11049
curl -fsS http://127.0.0.1:11145/
```

新实例健康后，原 hall/match 自动发现它，不需要重启旧实例。已有普通桌、已绑定百人代理不因扩容重分配。百人同代理同玩法仍只有一个房间。

本例预留 10033～10038 为游戏实例入口，管理用 10039；继续增加更多实例前，先按平台端口规划调整生成规则和映射。

## 10. 同域名正式地址

平台给出域名后，publicProduction 可改为：

```js
const publicProduction = {
  hall_url: 'https://game.example.com',
  game_ws_url: 'wss://game.example.com:8445',
  hundred_ws_url: 'wss://game.example.com:8445/hundred',
};
```

大厅、资源和电子 API 共用 HTTPS 443。四个游戏实例的公开配置自动使用 8445～8448；平台需按 [正式模板](deploy/nginx-production.conf) 为每个游戏端口分别配置对应实例的 HTTP 和 WS 上游。平台终止 HTTPS/WSS，容器内部使用 HTTP/WS。

公开地址和服务配置是启动快照。旧部署切换时按 [Docker 部署的维护流程](Docker部署.md#7-版本发布和配置更新) 迁入业务凭证和公开地址，更新静态资源挂载和平台转发，重建容器并移除旧资源容器及独立资源入口。

## 11. 排查入口

| 现象 | 查看什么 |
| --- | --- |
| 导出拒绝 | 目标目录是否非空；已有生产目录不能重复首次导出 |
| 启动提示挂载源不存在 | bind source 路径和首次导出是否完成 |
| 权限错误 | UID 10001 能否遍历生产目录并读取配置 |
| 游戏服反复退出 | Redis 连通性、实例 ID 重复、lottery/资金映射、控制密钥、启动日志 |
| 平台 502 | 平台能否访问 216 的宿主机映射端口 |
| 大厅正常，仅电子 API 返回 502 | 检查 `docker compose ps slots`、slots 日志和网关到宿主机 9748 的内网连接 |
| 只有实例 1 可进 | 平台第二入口的 WS 升级（含 /hundred）是否转到 11046，公开 URL 是否匹配 |
| 仍显示 dev/local | 是否用到旧容器、旧镜像、源码 ecosystem 或手工旧启动命令 |
| 配置改了没有生效 | 是否修改挂载配置，以及是否按维护流程更新启动快照 |
| 普通页面正常、购票/退款失败 | 实际 data-center/lottery 协议、地址、凭证和权威资金回执 |

请在实际 Linux 部署机执行本例并验证平台转发和真实后端资金链路。
