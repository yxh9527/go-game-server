# game-server 多实例部署与运维

Docker 默认启动四个 game-server。普通棋牌按桌承载，单场比赛也可以把不同桌放到不同实例。百人游戏按代理固定分配实例，不同代理可以在不同实例。同一代理、同一游戏、同一玩法只有一个房间。

## 1. 归属与异常边界

| 场景 | 行为 |
| --- | --- |
| 普通棋牌 19/24/25/26/27/28/30/31/32 | hall 发现可接收新桌的实例，返回实际桌主地址；同桌、重连保持原归属 |
| 普通游戏异常 | 不保存恢复检查点，不重建故障房间，不把原桌静默替换成别桌；记录详细错误 |
| 比赛 | match 统一管理名单、积分检查点、排名、盲注、暂停和退款；game-server 各自执行分配到的桌 |
| 比赛换桌 | 所有相关桌当前手牌及结算动画完成后，准备、提交分桌；match 权威事务确认后才放行下一手 |
| 比赛异常 | 状态丢失、进程更换、牌局报错、积分/分桌不一致，作废并原路全退首次报名和已支付复活的现金、服务费及原票 |
| 暂时网络不可达 | 沿用故障观察阈值，默认至少 3 次失败且持续 60 秒后作废；确认状态丢失无需等待 |
| 百人游戏与辅助连接 | 按可信代理固定实例，同代理全部百人玩法共用该实例；已承载代理百人归属的节点不可在线排空 |

异常日志不负责扣款、退款或派奖。原权威资金接口的幂等、在途确认和防重继续生效，不能从错误日志自动重放资金。

## 2. 入口和配置

```text
第三方 nginx / WSS :8445 → Docker 主机 :11045 → game-server-1:11045
第三方 nginx / WSS :8446 → Docker 主机 :11046 → game-server-2:11045
第三方 nginx / WSS :8447 → Docker 主机 :11047 → game-server-3:11045
第三方 nginx / WSS :8448 → Docker 主机 :11048 → game-server-4:11045
代理 A 的百人 /hundred                     → A 的固定实例
代理 B 的百人 /hundred                     → B 的固定实例（可以与 A 不同）
```

全部入口可以使用同一个域名、不同端口。每个入口必须固定转发到其对应实例，不可随机均衡。普通 HTTP 仍分别转到宿主机 11041、11142、11143、11144（容器内均为 11041）。nginx 由第三方平台负责，不包含在 Compose 中。

集中配置仍是 `ecosystem.config.cjs`，不需要 `.env`：

| 配置 | 说明 |
| --- | --- |
| common.game_server_directory | Docker 默认 true，使用共享 Redis 动态目录；false 保留旧固定槽位模式 |
| 每节点 public_hundred_ws_url | 该节点百人辅助连接入口；默认与本节点公开游戏端口相同，路径 /hundred；所有节点都需配置转发 |
| common.game_server_legacy_index_count | 上版固定槽位数量，默认 2；只用于避开历史预留房号，按实际旧部署填写 |
| gameServerCount | 默认 Docker 4，Compose 显式传入 4。配套扩容文件仅给第五实例传入 5 |
| gameServers() | 每个实例唯一 id、slot、内网 WebSocket 地址（11045）、公开 WS 地址；默认公开端口依次递增 |
| matchControlSecret | 所有比赛调度节点共用的服务间签名密钥 |
| services.match.tournament_failure_timeout_ms | 可选，持续不可达观察时间，默认 60000；允许 1000～3600000 |
| services.match.distributed_tournaments | 动态目录模式默认启用；不要在有活动比赛时改回旧模式 |

动态目录的在线成员来自 Redis，不要求已经运行的 hall、match 重启以读入新增节点。新增实例仍必须有完整配置、唯一身份和可达的公开入口。

## 3. 首次切换

从旧单实例或固定 slot 版切换到动态目录版，需要维护窗口：停止新入桌和新比赛，等待旧牌局、比赛结束，确认无未完成的带入责任，再部署完整生产包。不能把旧进程的内存桌直接转换成新目录归属。

如果旧版在 11041 同时提供 HTTP/WS，即使已使用动态目录，本次拆分监听仍需维护窗口：协调游戏服与 hall/match 的配置和进程、Compose 端口映射和平台上游切换。保留公开 URL、原 HTTP 端口和 Redis 目录。详见 [Docker 部署的维护流程](Docker部署.md#7-版本发布和配置更新)。

仍使用固定多实例槽位（`game_server_directory: false`）的部署，修改内部地址会触发旧拓扑指纹保护。应在同一维护窗口排空后按本节迁移到动态目录，并保留实际旧槽位数量，不能仅修改端口后启动。

不要删除历史房号、资金、会话或比赛键。动态目录模式不再要求清除旧 `gogame:game-server-topology:v1` 指纹，该键只约束仍使用旧模式的进程。首次升级后，后续增容才可以按下一节在线进行。

构建、挂载、PM2 启动见 [Docker部署](Docker部署.md)。挂载的各服务目录、`shared/` 和 `ecosystem.config.cjs` 应来自同一个生产包，容器按该包的清单启动 JS 或 JSC；JSC 的构建与运行必须使用相同的 Node.js、V8、操作系统及 CPU 架构。

## 4. 在线增容

已有两个实例且已完成独立 WS 监听迁移、使用 Redis 动态目录时，先配置第三、第四个公开入口，分别转发至宿主机 11047、11048，再用当前 Compose 文件仅启动新增实例：

```sh
docker compose up -d --no-build --no-deps --wait --wait-timeout 180 game-server-3 game-server-4
```

从四个增到五个时，平台先配置第五个入口 `wss://你的域名:8449 → Docker主机:11049`，保留 `/`、`/hundred` 路径和 WebSocket 升级。普通 HTTP 走 11145。然后执行：

```sh
docker compose -f compose.yaml -f compose.scale-out.yaml config
docker compose -f compose.yaml -f compose.scale-out.yaml up -d --no-build --no-deps game-server-5
docker compose -f compose.yaml -f compose.scale-out.yaml logs --tail=100 game-server-5
docker compose -f compose.yaml -f compose.scale-out.yaml port game-server-5 11045  # 宿主机 11049
curl -fsS http://127.0.0.1:11145/
```

配套文件复用第四实例的镜像、只读挂载、健康检查与网络，覆盖应用名称、宿主机端口和该容器的实例数量。`ports: !override` 需要 Docker Compose 2.24.4 或更新版本，参见 [官方合并说明](https://docs.docker.com/reference/compose-file/merge/#replace-value)。新实例健康注册后可接收新普通桌，在后续比赛检查点也可接收比赛桌。

启动后用平台管理凭证查看目录：

```sh
curl -fsS -H "X-Admin-Token: $ADMIN_TOKEN" http://127.0.0.1:10040/internal/v1/management/game-servers
```

`ADMIN_TOKEN` 是本次 shell 中的示例变量，也可直接换成真实独立管理凭证；不要使用玩家 token。原有管理认证和平台权限隔离继续有效。

其他数量按同样方式增加唯一实例配置、容器、映射和平台入口。不能使用 `pm2 scale` 或无身份配置的 `compose --scale` 自动复制桌主。

## 5. 排空和缩容

```sh
curl -fsS -X POST -H "X-Admin-Token: $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"draining":true}' \
  http://127.0.0.1:10040/internal/v1/management/game-servers/game-server-2/drain
```

排空命令存入 Redis，最多一个续租周期（默认 8 秒）被游戏进程读取；hall 读取目录后停止给它分配新桌。进程重启也不会自动清除排空标记。

普通桌完成当前手牌及原结算、带出后关闭，不转移在局现金筹码；玩家收到原房间关闭通知，再从 hall 进入可用桌。比赛在全场下一检查点把该实例上的桌转给可接收实例，资金和比赛排名仍由原 match 权威事务负责。迁桌仍使用原 `20004` 通知；client-web 响应适配器查询 hall 的真实桌主后重连，不修改 static 原文件。

重复查询目录，确认该实例 `tables=0` 且 `matches=0`，并已完成原资金责任，再停止容器：

```sh
docker compose stop game-server-2
```

不要通过强停有在局桌的容器缩容。需要取消排空时对相同接口提交 `{"draining":false}`。已登记代理百人归属的任何实例，排空均返回 409，即使当前百人房间尚未创建；需要维护结清相关代理的下注、上庄及任务后，停止原实例，再按维护流程调整归属，不在后台自动迁移进行中的百人牌局。只有尚未分配百人代理的实例可走普通在线排空流程。

## 6. Redis 数据和租约

所有实例、hall、match 使用同一共享 Redis。

| 键 | 用途及生命周期 |
| --- | --- |
| gogame:game-server-instance:实例ID | token 租约，30 秒，8 秒续期；防同 ID 双进程，丢失归属时终止进程 |
| gogame:game-server-registry:v2 | 节点元数据、健康、排空及统计；token 必须与当前租约一致才作为在线节点；离线条目保留排空意图 |
| gogame:hundred-agent-owners:v1 | 可信代理 ID → 唯一百人实例 ID，首次选择通过 Lua 原子固定；不设过期，新增实例不改已有归属，原实例失效不另建替代房间 |
| gogame:game-server-room-allocation-cursor | 新普通桌轮转游标 |
| gogame:room-index:v2:代理:游戏:配置 | 原子全局高水位，预留 128 个 roomIndex；高水位达到上限后扫描并循环复用已关闭的本地 roomIndex，必须保留 |
| gogame:tournament-room-sequence:v2 | 比赛全局桌号序列，必须保留 |
| gogame:tournament-control-sequence:v2 | 控制请求单调序列，阻止旧协调者延迟请求覆盖新状态，必须保留 |
| gogame:tournament-plan:v2:代理:比赛 | 活动分桌协调计划、版本及节点进程身份，不保存进行中的手牌；完成回收/作废后固定保留一小时，重复清理不续期 |
| 同计划键后缀 :lock | 30 秒带 token 协调锁，8 秒续期，提交检查锁归属 |

普通 roomId 仍是 `cfgId * 10000 + roomIndex`。roomIndex 范围为 0～9999。高水位达到上限后，房间池只循环选择当前 registry 中没有活动房间的索引，不清空 Redis 高水位，也不复用仍在运行的房间身份。Redis 丢失不承诺无损恢复旧身份。

租约失效后停止接收 HTTP、WS 和新 tick；在途权威资金操作保留原幂等编号。比赛重新遇到已更换或状态丢失的进程会作废退款，不在新进程重建已进行的牌局。游戏进程保留一小时终态标记，作废/回收后拒绝迟到开桌；等待中的权威读取返回后也再次检查，重复清理不续期。

## 7. 普通游戏详细错误日志

结构化日志先记录异常，再逐桌记录关联信息：

- 时间、事件、实例 ID、PID、致命标记、错误码、message、stack 与 cause。
- 房间所属代理、游戏/roomType、房间 ID、局号、手牌 ID、阶段、截止时间、生命周期。
- 玩家 UID、座位、筹码、机器人标记、已下注；旁观者 UID。
- 资金 roundId、reservationId、版本、阻塞状态、最近方法、原请求编号、尝试次数、确认状态。
- 是否存在待入桌、带出、关桌任务；`recovery=disabled`、`fundsReplay=false` 明确不从日志恢复牌局或重放资金。

不记录登录 token、签名密钥、原请求/配置全文、玩家暗牌。原有资金确认失败仍由既有权威处理，不把日志变成另一套资金账本。建议日志采集保留 JSON 原行，并按实例、代理、房号、roundId、请求 ID 检索。

```sh
docker compose logs --since=30m game-server-1 game-server-2
```

Compose 当前日志策略每容器最多约 100MB（20MB × 5），需要长期留存时接入现有平台日志采集。

## 8. 验证和压测

```sh
npm test
node --import tsx --test test/shared/game-server-directory.test.ts test/game-server/directory-room-pool.test.ts test/match/distributed-tables.test.ts test/hall/distributed-room-route.test.ts
node --import tsx test/performance/game-server-load.ts --instances=2 --clients=128 --seconds=5 --output=load-result.json
docker compose exec hall /usr/local/bin/gogame-tool validate-deployment /Server
```

Redis 集成测试启动全新、仅回环监听且不持久化的临时 Redis，从不连接业务 Redis；需安装 redis-server 或通过 `GOGAME_TEST_REDIS_SERVER` 指向测试程序，否则会明确 skip。Windows 本次使用 Microsoft 存档版 3.0.504 验证实际 Lua/租约/原子序列，生产 Redis 版本仍需在部署环境验证。

覆盖在线发现、并发房号、旧索引迁移、排空、跨实例比赛分桌/迁桌、暂停、晚报名/复活、丢回执防重、故障作废和原路全额退款。测试钱包用于验证流程，不替代真实后端支付验收。

百人新增覆盖：不同代理落不同实例；同代理只落一个实例；同代理同游戏同玩法只建一房；同代理玩家共享期号、倒计时、开奖结果和路单；普通主桌和代理辅助连接跨节点配对；错误实例不能重复建房；扩容不移动原代理；原归属离线拒绝替代开奖。运行 `node --import tsx --test test/game-server/hundred-agent-routing.test.ts` 使用隔离 Redis 验证。完整行为见 [百人代理归属与单玩法唯一房间](协议/游戏/百人代理归属与单玩法唯一房间.md)。

压测脚本启动独立 Node 进程和真实 WS/业务 handler，测旁观连接与心跳吞吐、延迟、CPU、RSS、事件循环延迟。它使用 dev 身份和钱包，没有真实下注结算，不代表线上用户容量。实测记录见 [多实例验证记录](多实例验证记录-2026-12-01.md)。

部署检查脚本只读健康、共享目录和公开 WS 心跳，不做登录、下注或资金写入。它会拒绝重定向并列出失败项目。部署前用 `docker compose -f compose.yaml -f compose.scale-out.yaml config` 核对第五实例发布 11145:11041 和 11049:11045，保留七项只读挂载并启动正确的 PM2 应用。镜像构建/启动、平台入口和真实资金故障联调须在部署环境验收。
