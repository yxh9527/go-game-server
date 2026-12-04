# 线上 Docker 配置 Demo

本例在一台 Linux 主机跑七个容器：`hall`、`client-web`、`match` 和四个 `game-server`。每个游戏服容器运行一个游戏进程。复用根目录的 `compose.yaml`，平台 nginx 提供 HTTPS/WSS。

示例地址：Docker 宿主机 `172.21.211.216`，后端 `172.21.211.214`，平台域名 `game.example.com`。域名、后端端口和凭证都要换成实际值。

## 1. 构建并导出

把完整源码（含 `static`）放到 Linux 主机的 `/opt/gogame/source`。使用包含最新版修复的源码，在该目录执行：

```bash
cd /opt/gogame/source
docker compose config --quiet
docker compose build hall

sudo mkdir -p /opt/gogame/production
docker run --rm --user 0 --entrypoint node \
  --mount type=bind,source=/opt/gogame/production,target=/export \
  gogame-node:production /usr/local/lib/gogame-export.cjs
sudo chown -R 10001:10001 /opt/gogame/production
```

七个容器共用 `gogame-node:production`，构建一次即可。导出命令用于首次部署，要求目标目录为空。更新线上版本时先把新产物导出到另一个空目录，保留线上配置，并在维护窗口切换挂载路径。

## 2. 填写生产配置

编辑 `/opt/gogame/production/ecosystem.config.cjs`。只改下面对应的配置块和字段，保留镜像生成的 PM2 配置及 `boot.cjs` 入口。

```js
const common = {
  game_server_directory: docker,
  game_server_legacy_index_count: 2,
  data_center: '172.21.211.214:50051',  // data-center 的实际业务 gRPC 地址
  data_center_token: '<实际 data-center 凭证>',
  redis: {
    host: ['172.21.211.214:6379'],
    user: '',  // 只有 Redis 未启用 ACL 用户时才留空
    pwd: '<实际 Redis 密码>',
  },
  lottery: '172.21.211.214:50052',  // 50052 是示例，换成实际 lottery gRPC 端口
  log: '',
};

const matchControlSecret = '<随机值 A>';

const publicProduction = {
  hall_url: 'https://game.example.com:10031',
  client_url: 'https://game.example.com:10032',
  game_ws_url: 'wss://game.example.com:10033',
  hundred_ws_url: 'wss://game.example.com:10033/hundred',
};
```

在 `services.match` 里将 `admin_token` 的值填为另一个独立的随机值 B。`matchControlSecret` 会由比赛服和游戏服共用。可以用 `openssl rand -hex 32` 分别生成 A 和 B。七个容器共用 Redis。容器访问同机后端时，可用 `host.docker.internal:实际端口`。

```bash
sudo chmod 640 /opt/gogame/production/ecosystem.config.cjs
```

## 3. 平台网关转发

| 平台入口 | 固定转发目标 |
| --- | --- |
| `https://game.example.com:10031` | `http://172.21.211.216:11042`（大厅） |
| `https://game.example.com:10032` | `http://172.21.211.216:4000`（游戏资源） |
| `wss://game.example.com:10033/` 和 `/hundred` | `http://172.21.211.216:11045`（游戏服 1） |
| `wss://game.example.com:10034/` 和 `/hundred` | `http://172.21.211.216:11046`（游戏服 2） |
| `wss://game.example.com:10035/` 和 `/hundred` | `http://172.21.211.216:11047`（游戏服 3） |
| `wss://game.example.com:10036/` 和 `/hundred` | `http://172.21.211.216:11048`（游戏服 4） |

游戏服 2～4 的对外端口从第一个端口开始依次加 1。四个 WS 入口各自绑定一个实例，保留原路径及 `Upgrade`、`Connection` 请求头。如果浏览器从资源域请求 `/internal/v1/do` 或 `/api/internal/v1/do`，网关应将这两条路径转到大厅 `11042`。宿主机端口只向需要访问的内网节点开放。

上述游戏入口的普通 HTTP 请求不升级协议，仍分别转到宿主机端口 11041、11142、11143、11144。

比赛后台继续用现有 NewAdminclient 的域名。它的 `/api/auth/v1/gogame-match/*` 走现有 web-api 网关，并保留原路径。给 **web-api 进程**设置：

```dotenv
GOGAME_MATCH_INTERNAL_URL=http://172.21.211.216:11040
GOGAME_ADMIN_TOKEN=<与 services.match.admin_token 相同的随机值 B>
```

`match:11040` 和 `/internal/v1/management/*` 仅供内网调用。后台用户通过 NewAdminclient 登录后选择代理，浏览器无需配置服务间凭证。上线时需同时发布包含新版页面的 NewAdminclient 和包含新版管理路由的 web-api。

## 4. 启动并验收

```bash
cd /opt/gogame/source
docker compose up -d --no-build --wait --wait-timeout 180
docker compose ps

curl -fsS http://127.0.0.1:11042/health
curl -fsS http://127.0.0.1:11040/health
curl -fsS http://127.0.0.1:11041/
curl -fsS http://127.0.0.1:11142/
curl -fsS http://127.0.0.1:11143/
curl -fsS http://127.0.0.1:11144/
curl -fsSI http://127.0.0.1:4000/2.0.1279/
docker compose exec hall node /usr/local/lib/gogame-validate.cjs /Server
```

验收时确认七个容器健康，hall、match、四个游戏服的响应都是 `env=prod`，四个游戏服都是 `wallet=online`，网关公开地址的主 WS 和 `/hundred` 均通过检查。再用正式 open-api 链接登录，并在现有管理后台选代理查看比赛列表。正式资金结算和退款另做业务验收。

已有两个游戏服且已启用 Redis 动态目录时，先补好网关的第三、第四个入口，再执行 `docker compose up -d --no-build --no-deps --wait --wait-timeout 180 game-server-3 game-server-4`。已有实例和房间继续运行。

如果启动卡在健康检查，先看 `docker compose ps` 和对应服务的 `docker compose logs --tail=100 服务名`。公开 `/health` 返回 HTML 时，检查网关是否把大厅入口指到了 `11042`。
