# 线上 Docker 部署手册

本手册按你的服务器配置。Docker 宿主机是 **172.21.211.219**，Redis 是 **172.21.211.219:9531**。一共启动八个容器：日志、大厅、游戏资源、比赛和四个独立的游戏服。

| 项目 | 路径或地址 |
| --- | --- |
| 源码和 Compose | `/root/games/go/game-server` |
| 生产包和挂载配置 | `/opt/gogame/production` |
| Docker 镜像 | `gogame-node:production` |
| 对外域名示例 | `game.example.com` |

容器由 PM2 读取生产包的 `ecosystem.config.cjs`，按 `shared/cjs-manifest.json` 运行 JSC 字节码或纯 JS。源码用于构建镜像。部署时编辑导出的 `/opt/gogame/production/ecosystem.config.cjs`，Compose 将它作为 `/Server/ecosystem.config.cjs` 挂载给 PM2。gogame 的业务配置集中在这份文件，Docker 无需另外创建 `.env`。

## 1. 补齐资源并构建镜像

将完整静态资源上传到 /root/games/go/game-server/static/。普通 Git 拉取不包含这个目录。构建阶段需要大厅、游戏客户端和头像资源。同一宿主机的容器共享导出后的那一份 static/。

下面的命令在服务器上以 root 执行。任一检查失败就先补齐缺少的文件。

```bash
(
  set -e
  cd /root/games/go/game-server

  for file in static/hall/21/0/index.html static/client/2.0.1279/index.html; do
    test -s "$file" || { echo "缺少静态资源：$PWD/$file" >&2; exit 1; }
  done
  test -d static/avator || { echo "缺少头像目录：$PWD/static/avator" >&2; exit 1; }

  docker compose config --quiet
  docker compose build hall
  docker image inspect gogame-node:production --format '{{.Id}}'
)
```

所有容器共用一个镜像，所以构建一次即可。镜像需要包含支持日志收集和 lottery Redis 发现的新版代码。已有该版本镜像时，可以直接下一步。

## 2. 导出生产包

在你的源码目录 `/root/games/go/game-server` 执行。第一步从这里构建镜像，第二步从镜像导出已编译的生产包。导出目标 `/opt/gogame/production` 是当前 `compose.yaml` 中的宿主机挂载目录。

首次导出要求目标目录为空。已有生产包时保留其中的线上配置。更新版本时先将新镜像导出到另一个空目录，再按维护流程切换 Compose 挂载。

```bash
(
  set -e
  cd /root/games/go/game-server
  prod=/opt/gogame/production
  mkdir -p "$prod"
  args=(--rm --user 0 --entrypoint node)
  args+=(--mount "type=bind,source=$prod,target=/export")
  args+=(gogame-node:production)
  args+=(/usr/local/lib/gogame-export.cjs)
  docker run "${args[@]}"
  test -s "$prod/ecosystem.config.cjs"
  chown -R 10001:10001 "$prod"
)
```

导出后，/opt/gogame/production 应该包含 ecosystem.config.cjs、logServer/、hall/、client-web/、match/、game-server/、shared/ 和 static/。源码目录也有一个同名 CJS，它是源码入口。线上使用镜像导出的那份文件。

`gogame-tool` 使用镜像内 `/usr/local/lib/gogame/` 的工具，工具的执行格式与挂载包的 JS 或 JSC 格式无关。Docker 工具和镜像依赖不会导出到宿主机。

## 3. 修改生产配置

```bash
vi /opt/gogame/production/ecosystem.config.cjs
```

找到下面三个配置块并修改值，保留文件里的 PM2 入口、服务配置和实例生成逻辑。把域名和凭证占位符换成实际值。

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
  hall_url: "https://game.example.com:10031",
  client_url: "https://game.example.com:10032",
  game_ws_url: "wss://game.example.com:10033",
  hundred_ws_url: "wss://game.example.com:10033/hundred",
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

把表中的公网域名换成你的实际域名。游戏服 2～4 的公开 WS 端口由第一个公开端口依次加 1。

| 平台公开入口 | 普通 HTTP 上游 | WS 上游 |
| --- | --- | --- |
| https://game.example.com:10031 | 172.21.211.219:11042 大厅 | — |
| https://game.example.com:10032 | 172.21.211.219:4000 游戏资源 | — |
| game.example.com:10033 | 172.21.211.219:11041 | 172.21.211.219:11045 游戏服 1 |
| game.example.com:10034 | 172.21.211.219:11142 | 172.21.211.219:11046 游戏服 2 |
| game.example.com:10035 | 172.21.211.219:11143 | 172.21.211.219:11047 游戏服 3 |
| game.example.com:10036 | 172.21.211.219:11144 | 172.21.211.219:11048 游戏服 4 |

每个公开游戏入口的 / 和 /hundred 都固定转到对应游戏服。带 WebSocket Upgrade 的请求走 WS 上游，保留 Upgrade、Connection 和原路径。如果资源域收到 /internal/v1/do 或 /api/internal/v1/do，将这两个路径转到大厅 11042。

比赛后台从现有 NewAdminclient 进入。平台网关把 /api/auth/v1/gogame-match/* 转发给 web-api，保留路径。给 **web-api 自己的进程**配置下面两项，比赛服 11040 和内部管理路由只在内网访问。

```dotenv
GOGAME_MATCH_INTERNAL_URL=http://172.21.211.219:11040
GOGAME_ADMIN_TOKEN=<与 services.match.admin_token 一致>
```

## 5. 启动并验收

```bash
(
  set -e
  cd /root/games/go/game-server
  prod=/opt/gogame/production

  for file in ecosystem.config.cjs shared/cjs-manifest.json \
    static/hall/21/0/index.html static/client/2.0.1279/index.html; do
    test -s "$prod/$file" || { echo "生产包缺少：$prod/$file" >&2; exit 1; }
  done
  for entry in logServer/src/boot hall/src/boot match/src/boot client-web/src/boot game-server/src/boot shared/cjs-runtime; do
    test -s "$prod/$entry.jsc" || test -s "$prod/$entry.js" || {
      echo "生产包缺少：$prod/$entry.jsc 或 $prod/$entry.js" >&2
      exit 1
    }
  done

  docker compose up -d --no-build --wait --wait-timeout 180
  docker compose ps
)
```

日志服务先就绪，其余容器陆续启动。八个容器都健康后，在服务器执行：

```bash
cd /root/games/go/game-server

curl -fsS http://127.0.0.1:11042/health
curl -fsS http://127.0.0.1:11040/health
for port in 11041 11142 11143 11144; do
  curl -fsS "http://127.0.0.1:$port/"
  printf '\n'
done
curl -fsSI http://127.0.0.1:4000/2.0.1279/
docker compose exec -T hall /usr/local/bin/gogame-tool validate-deployment /Server
```

大厅、比赛、四个游戏服的健康响应应显示 `env=prod`，游戏服应显示 `wallet=online`。最后一条命令检查公开大厅、资源、Redis 实例目录以及四个游戏服的主 WS 和 `/hundred` 心跳。再用正式 open-api 登录链接走一次大厅进房，并在 NewAdminclient 选择代理查看比赛列表。

## 6. 常见报错

| 报错 | 检查项 |
| --- | --- |
| ENOENT: /build/static | 源码目录缺静态资源。补齐第 1 节要求的文件，再构建镜像。 |
| bind source path does not exist | 生产包未导出，或 Compose 的 source 路径指错了。必须先完成第 2 节。 |
| -bash: /usr/local/lib/gogame-export.cjs: No such file or directory | 导出命令被断行，Bash 在宿主机执行了镜像内的脚本路径。复制第 2 节完整命令块。 |
| lottery 连接失败或超时 | 确认已构建新版、Redis 地址正确，go-lottery 有一个有效注册地址且容器可达。 |
| 容器没通过健康检查 | 运行 docker compose ps 和 docker compose logs --tail=100 服务名，查看第一个失败的服务。 |
| 公网 /health 返回 HTML | 检查平台网关的大厅入口是否转向 11042。 |
| HTTP 正常，游戏 WS 连不上 | 检查升级请求是否走 11045～11048，普通 HTTP 仍走表中对应端口。 |
