# slots 独立服务与 RPC

本文是 PG 电子服务的公共接入文档。接入游戏见[玩法清单](../src/http/games.ts)，有选择步骤的玩法见第 6 节。开发约束见 [slots/AGENTS.md](../AGENTS.md)，服务合同以 [SlotsRpc](../src/rpc/types.ts) 为准。

**生产边界：** Node 已定义 PG 专用合同。正式开注前，Go data-center 必须实现并联调 `doSlotbet`、`getSlotbet`、`slotHistory` 三项业务操作，并完成赔率验收。48 当前使用估算卷轴，生产默认关闭新付费局。开发回放、试玩和本地 RPC 测试不能替代正式资金验收。

## 1. 服务入口和环境

`slots` 是独立 HTTP 进程，不是 `game-server` 的房间模块。由 [boot.ts](../src/boot.ts) 启动，在 [rpc/index.ts](../src/rpc/index.ts) 选择环境，向 HTTP 处理器和超时任务注入同一份 RPC 与存储。游戏逻辑只计算结果，不创建连接、不持有玩家全局状态。

| 能力 | [开发 dev](../src/rpc/dev.ts) | [生产 prod](../src/rpc/prod.ts) |
|---|---|---|
| 身份与余额 | 本机试玩会话、内存钱包 | data-center 校验身份和资料，按代理路由查询权威余额 |
| 进行中局 | 进程内 `MemoryStore` | 共享 Redis 保存完整候选、游标、资金意图和期限 |
| 扣费与派彩 | 本地账本模拟预占、派彩和幂等回执 | `GogameStorageService.Call` 的 PG 专用业务操作 |
| 历史 | 最近 50 个已结清局 | data-center 查询统一结算注单，Redis 只短期缓存结果 |

开发会话、模拟账本和内存存储位于 `cache/slots/`，不进入生产包。开发进程之间不共享这些数据。正式环境缺少 Redis、在线钱包配置或存储凭证时不得回退试玩。

## 2. 一次付费对应一整局

一局从一次付费主旋转开始，包含该次付费触发的所有免费旋转及加转。`sid` 标识一把，`psid` 标识整局，主旋转的 `sid` 同时是 `psid` 和资金 `roundId`。编号使用字符串；资金字段以整数分传输，时间为 Unix 毫秒。

```mermaid
flowchart TD
    A[客户端 Spin] --> B[校验请求和 getUser]
    B --> C[加玩家锁，读取并恢复原局]
    C --> D{前驱和档位}
    D -->|最近一次重发| E[返回原结果]
    D -->|无效| F[拒绝，不推进]
    D -->|合法| G{有未完成局吗}
    G -->|否| H[doSpin 校验付费资格和余额]
    H --> I[生成整局并保存候选与资金意图]
    I --> J{paid 回执}
    J -->|明确奖池不足| K{已重试 50 次吗}
    K -->|否| L[retrySpin 换新局号]
    L --> I
    K -->|是| M[返回 POOL_INSUFFICIENT]
    J -->|明确余额不足| F
    J -->|成功且有免费把| N[保存游标和期限，返回首把]
    J -->|成功且仅一把| O[保存终态，返回结果]
    G -->|是| P[doSpinFree 读取下一把]
    P --> Q{末把吗}
    Q -->|否| R[保存游标，返回当前把]
    Q -->|是| S[保存 settle 意图并结清]
    S -->|已确认| O
    S -->|未确认| T[保留原交易等待查证]
    J -->|未确认| T
```

图中所有持锁路径都在请求结束时释放本次锁。首把请求的前驱 `id` 为 `"0"`，以后为上一把 `sid`。[generateRound](../src/core/round.ts) 在扣款前算完主旋转和全部免费加转；若仍未结束且将超过 2,048 把，拒绝该候选，不截短已受理局。免费续转锁定 `cs/ml`，只读下一把，不再开奖、扣款或申请奖池。重连只能看到已展示的盘面。

所有 v4 玩法在写入 `paid` 意图前，先用该玩法的生成响应编码器逐把检查主旋转、续转和每个候选分支。任何一把不能编码都拒绝整局，不扣款、不预占、不保存待补扣交易。实际响应仍以权威钱包回执校正后的余额为准。

最近一次请求的同前驱、同档位重发返回同一业务结果，HTTP 按本次请求的 marker 重新编码。不同档位或失效前驱不能推进游标。新局可以采用新版本，已受理的免费旋转不得因版本变更重新生成。

入场 `GameInfo/Get` 在未玩过或没有历史数据时返回游戏 `config.initial` 固化的 `testData/init_<gameId>.json` 初盘面（如 74 保留 `rl`、`orl`、`ssb`、`ss`）；已有局状态时返回实际盘面。初盘面只用于展示，不参与扣款、开奖、派彩或历史结算，运行时不读取 `testData`。

旺旺旺（24）和爱尔兰精灵（60）的 v2 `GameInfo` 只在 `dt.ls.si` 返回盘面，`dt.bl`、`dt.cc` 为当前可展示的钱包余额和币种。`dt.si` 是 `Spin` 的结果位置，不用于入场。爱尔兰精灵已结局后若钱包另有收支，当前余额可与上次交易的 `dt.ls.si.bl` 不同。

爱尔兰精灵（60）重进时，`dt.ls.si` 保留最后已展示的 `sid`、盘面、余额和 `nst`。未到期的普通连消（4）、免费旋转（21）及免费连消（22）由原客户端用该 `sid` 续转，不提前结清或重新扣款。五分钟从原始付费请求计，重进不延长。

## 3. 身份和资金 RPC

[开发与生产](../src/rpc/types.ts) 共用同一组接口。HTTP 不直接访问钱包、Redis 账本或 ES，不能使用客户端提交的用户、代理、币种或开奖结果作为结算依据。

| Node 接口 | 正式调用 | 返回语义 |
|---|---|---|
| `getUser(token, gameId)` | `Authenticate` → `GetLoginData` → `GetBalance` | `userId`、`agentId`、`gameId`、`currencyType`、`account`、`cents` |
| `doSlotbet(bet)` | `doSlotbet` | `{cents}` 表示已确认的余额；`false` 仅表示未扣款的奖池拒绝 |
| `confirmSlotbet(bet)` | `getSlotbet` | 查询原交易；仅明确不存在时返回 `undefined` |
| `history(query)` | `slotHistory` | 按局分页的 `SlotRecord[]` |
| `summary(query)` | `slotHistory`，`summary: true` | 同时间窗的 `SlotSummary`，不按列表分页 |

正式 `atk` 由上游签发。鉴权时同时验证游戏权限，并核对登录资料中的用户、代理和币种。令牌、Cookie 和凭证不得写入局快照、注单或日志。PG 资金写入不调用旧 `SlotsDoBet` 或 `SlotsDoBetFree`。

开发和正式环境默认记录 GameInfo、Spin、玩家选择、历史和汇总协议明细。用浏览器响应头 `X-Slots-Request-Id` 在 `logs/main.log` 查同一 `requestId` 的 `slots protocol request` 与 `slots json`（v2）、`slots proto`（v4）或 `slots web`（历史、汇总及开发壳元数据）。登录只记录业务参数和公开配置，不记录凭证。按 `psid` 查看同局的所有 `sid`。`slots response interrupted` 表示服务端未写完响应连接就关闭；服务端已写完也不代表客户端已处理。日志包含游戏与余额数据，应限制读取权限，按容量规划留存；不能用日志替代账本。

客户端只可见已经展示的结果。GameInfo、Spin、选择回包和所有游戏的新局 BetHistory 均不下发 `history.freeAt`、`round.freeAt`、`cascadeEvents` 等预生成标记、未选分支或内部卷轴组。历史事件 `ge`、免费进度 `fs`、扩展块与派奖明细仍按各游戏协议返回。

以下是有免费旋转的成功路径。资金端在 `paid` 时就必须覆盖整局，不能等玩家走到末把才尝试从奖池取钱。

```mermaid
sequenceDiagram
    participant C as 客户端
    participant S as slots 进程
    participant R as Redis
    participant D as data-center
    participant W as 权威资金端
    C->>S: Spin，前驱 id 和档位
    S->>D: Authenticate 和 GetLoginData
    D-->>S: 可信玩家、代理和币种
    S->>W: GetBalance
    W-->>S: 余额（分）
    S->>R: 持锁保存完整候选、paid 意图和到期索引
    S->>D: doSlotbet，paid，complete=false
    D->>W: 原子扣款、派首把、预占剩余奖金并记凭证
    W-->>D: 已提交的原回执
    D-->>S: COMMITTED，cents，digest
    S->>R: 保存已确认游标和固定截止时间
    S-->>C: 只返回首把
    loop 末把之前的免费请求
        C->>S: Spin，上一把 sid
        S->>R: 每次重新持锁，按游标取下一把
        S-->>C: 返回本把，tb=0
    end
    alt 玩家请求末把
        C->>S: Spin，上一把 sid
    else 开局满五分钟
        R-->>S: 扫描到期索引得到玩家键
    end
    S->>R: 持锁复核，保存 settle 意图和完整历史
    S->>D: doSlotbet，settle，complete=true
    D->>W: 从预占结清，保存终态凭证
    W-->>D: 已提交的原回执
    D-->>S: COMMITTED，cents，digest
    S->>R: 写终态并移除到期索引
    opt 有在线请求
        S-->>C: 返回末把和结清余额
    end
```

图中省略后续在线请求重复的身份校验。`data-center` 与权威资金端是职责划分，不要求新增一层网络服务。具体事务由持有钱包与奖池写权限的后端执行。

### 3.1 `doSlotbet` 请求

幂等键为 `(userId, agentId, currencyType, gameId, roundId, phase)`。同一局最多有一次成功的 `paid` 和一次成功的 `settle`。资金端必须原子核对并保存操作结果及请求摘要；同键同报文返回原回执，同键不同报文拒绝，不允许重复扣付。

| 字段 | `paid` 主旋转 | `settle` 结清后续旋转 |
|---|---|---|
| `account` | 可信账户名 | 原账户名 |
| `debit` | 本局实际扣款 | 原下注金额，仅核对，不再扣款 |
| `payout` | 主旋转奖金 | 后续全部奖金，不含已派首把 |
| `reserve` | 为后续旋转预占的赔付额 | `0` |
| `refund` | `0` | 未使用的预占，退回奖池而非玩家 |
| `complete` | 无后续为 `true`，否则为 `false` | `true` |
| `record` | 首把明细；无后续时也是最终整局记录 | 完整整局记录，包含首把 |

`record.tid` 必须等于 `roundId`，`record.gid` 和 `record.cc` 分别匹配游戏和币种。`record` 是客户端历史结构，金额为**展示单位**，不能把其中的数值直接当作分。最终统一注单仅在 `complete=true` 时形成，详情存入 `go_gp_settlement.log`。资金凭证和历史投递是不同职责，报告写入失败不得重放资金操作。

例如，下注 18.00，主旋转中奖 3.00，免费奖励合计 12.00：

| 阶段 | debit（分） | payout（分） | reserve（分） | refund（分） | complete |
|---|---:|---:|---:|---:|---|
| `paid` | 1800 | 300 | 1200 | 0 | false |
| `settle` | 1800 | 1200 | 0 | 0 | true |

玩家只扣一次 18.00，到账合计 15.00，净输 3.00。后续派彩必须满足 `settle.payout + settle.refund = paid.reserve`，不能在免费局再次判断奖池是否足够。

### 3.2 回执、重抽与超时确认

`doSlotbet` 额外发送 `digest`，由 Node 对 [生产适配器](../src/rpc/prod.ts) 构造的请求正文执行 `JSON.stringify` 后计算 SHA-256 十六进制摘要，不含 `digest` 自身。资金端保留并回显原摘要。`getSlotbet` 只发送幂等键。所有回执都必须返回相同的幂等键。

| 权威结果 | 处理 |
|---|---|
| `COMMITTED`、`code=0`、`digest` 匹配、`cents` 合法 | 确认原交易，继续原局 |
| `paid` 返回 `REJECTED`、`code=8`、摘要匹配且无 `cents` | 确认未扣款、未预占。`retrySpin` 丢弃整局候选，换新局号重算；`retryDoBet` 首次之外最多重试 50 次，全部失败返回 `POOL_INSUFFICIENT` |
| `paid` 返回 `REJECTED`、`code=9`、摘要匹配且无 `cents` | 余额不足，返回 `INSUFFICIENT_BALANCE`，不重抽 |
| 查询返回 `NOT_FOUND`，无 `digest/code/cents` | 只可重送同一幂等键和原报文，不得重抽 |
| 网络超时、处理中、身份或摘要不匹配、结清拒付 | 保留待确认状态，先查原交易；不能按奖池拒绝处理 |

50 次限制针对奖池拒付后的新候选，不是允许重复扣款 50 次。网络错误码也不是资金业务拒付码。

## 4. 统一历史列表与汇总

两种环境和各玩法都走 `SlotsRpc.history`、`SlotsRpc.summary`。按可信身份及开局时间闭区间 `from ≤ bt ≤ to` 过滤，只取已结清整局。实际旋转由游戏 `genRecord` 生成 `bd[]`，历史查询不得重新开奖或计算输赢。

- **列表**：`slotHistory` 请求为四项身份字段加 `from/to/page/size`，页号从 1 开始。响应为同一身份加 `records`。按开局时间倒序、局内按实际旋转顺序。48 的 HTTP `bn/rc` 按整局分页，每页最多 50 局。
- **汇总**：同一操作改传四项身份字段加 `from/to/summary: true`，不传 `page/size`。响应为同一身份加 `summary: {count, debit, payout, lastId, lastTime}`。`count` 是全部 `bd` 行数，含免费把；金额按局累加，单位为分。无记录时 `lastId="0"`，其余均为 0。HTTP 负责换算展示单位，不翻页拼汇总。
- **缓存**：生产 Redis 按可信身份、时间范围、查询类型和分页条件区分，固定 180 秒，命中不续期。缓存不是权威注单，也不是资金确认凭证。

## 5. 多进程、退出与恢复

生产实例共用 Redis，Linux 正式进程启用端口复用。玩家锁按 `[agentId, userId, currencyType, gameId]` 区分，不能按会话令牌分锁。锁使用独立所有者令牌，租约 30 秒，持锁时续租；保存、释放均须核对所有者，过期进程不能覆盖新状态。

[整局服务](../src/session/rounds.ts) 和 [Redis 存储](../src/session/redisStore.ts) 共同维护以下时间边界：

| 状态 | 处理 |
|---|---|
| 原局未走完 | 从开局起固定 5 分钟截止，不因刷新、重连或免费续转延长。到期用未播放的预生成结果结清 |
| 资金操作未确认 | 先持久化原请求，5 秒后可由后台再次查证；请求到达也会先恢复 |
| 进程重启或玩家退出 | 活跃实例每秒扫描到期索引，每批最多 64 个身份，抢锁后复核最新状态，无需玩家在线 |
| 已结清 | 移出到期索引，终态快照保留 1 小时，读取不续期 |

未完成局不靠 TTL 删除。5 分钟是自动结算截止点；如果资金端不可用，保留待确认责任直至取得权威结果，不能把扫描到期视为到账成功。

```mermaid
flowchart TD
    A[玩家请求或定时扫描] --> B[取得玩家锁，重新读最新快照]
    B --> C{有待确认的资金意图吗}
    C -->|有| D[getSlotbet 查询原键]
    D -->|明确 NOT_FOUND| E[按原键和原报文重送]
    D -->|已有回执| F{校验身份、阶段和摘要}
    E --> F
    D -->|查询失败或处理中| G[保留意图，下次再查]
    F -->|无效或结清拒付| G
    F -->|paid 明确未扣款| H[恢复上一个终态，不发候选结果]
    F -->|已结清| I[写终态并移除索引]
    F -->|已付费，仍有后续| J{原局到期了吗}
    C -->|无，在途局| J
    C -->|无，已结清或空| K[无需回收]
    J -->|否| L[保留原截止时间和游标]
    J -->|是| M[取余下全部预生成结果，提交 settle]
    M -->|成功| I
    M -->|结果未知| G
```

回收者不需要玩家令牌，也不允许替玩家新开付费局。若进程在资金成功后、写回 Redis 前退出，下一实例必须从已保存的原意图查证，而不是调用 `retrySpin`。账本幂等与 Redis 锁缺一不可：锁负责串行推进，权威回执负责避免重复扣付。

## 6. 有选择步骤的玩法

以下路径相对于 `/game-api/<slug>/`。选择请求沿用该游戏 Spin 的 v4 信封、上把 `sid` 作为 `id` 和原注 `cs/ml`，选项为字段 41。选择本身是同一局的一把，沿用触发盘，不扣款。48 等无选择玩法不增加选择端点或计时器。

| 玩法 | 触发盘 | 选择请求 | 选项 |
|---|---|---|---|
| [67 少林足球](玩法/67/select.md) | `nst=31` | `v4/Spin/Free/PlayerSelection` | `ps=2…6`，分别 4、6、8、10、12 次 |
| [84 赏金女王](玩法/84/select.md) | 公共消除结束后 `nst=3` | `v4/Spin/Bonus` | `pft=0/1/2`，基础 20、10、5 次，另计夺宝加转 |
| [85 阿拉丁神灯](玩法/85/select.md) | `nst=3` | `v4/Spin` | `uft=0/1/2`，分别为高赔付、移动百搭、递增倍数 |

- **扣款前**锁定公共链、所有可选分支及超时随机选项，连同资金意图一起持久化。`paid.payout` 只派首把，`paid.reserve` 等于公共续转奖金加最高分支奖金。未选择或仍有公共消除时，局未结束，即使预占为零也不能提前结清。
- **展示触发盘后**有 30 秒选择。67、84 的普通 Spin 不得代替专用选择请求；85 由前驱所在阶段区分普通 Spin 与选择，零号选项合法。只接受一次选择；同前驱、同档位、同选项重发返回原选择把，不能换支。重连 `GameInfo/Get` 保留本局已推进的盘面，不跳过公共消除、选择或免费把，也不重置期限。
- **到期**由在线请求或后台任务持锁使用预抽选项，67 自动选择返回 `ias=true`。迟到的合法选择只能取回已锁定的自动结果，不能覆盖它。选定后仍可逐把播放；末把或开局满 5 分钟结清。整局截止优先，即便未播放到触发盘也使用预抽分支完成结算。
- **结清**只记录公共链和选定分支，`settle.payout` 包含公共续转和选定分支的实际奖金，`settle.refund` 将未用预占退回奖池。其他分支不下发、不记入历史。新接入的选择玩法须另行确认选项范围、时限及超时规则，不套用统一默认选项。

## 7. prod 怎样扩展

以下是 **Go 端对接要求和扩展建议**，不是已部署的后端实现。Node 侧已有 [prod.ts](../src/rpc/prod.ts) 和 [合同测试](../../test/slots/prod.test.ts)，可作为联调基准。不要在 Node 进程直连数据库、用本机余额代替权威余额，或把旧 Slots 资金接口改名转发。

### 7.1 现有传输和新增操作

复用 [GogameStorageService.Call](../../shared/rpc/proto/gogame.proto) 与 [存储客户端](../../shared/rpc/utils/gogameStorageGrpc.ts)。请求信封的 `operation` 是下面的大小写敏感操作名，`payload` 是 JSON 字符串；响应业务对象也写入 `payload` 字符串。不要把业务状态放在外层 `phase` 字段中。由 data-center 验证内部存储凭证并按白名单分发，客户端不得直接指定操作名。

| Go 端操作 | 必须完成 | 禁止行为 |
|---|---|---|
| `doSlotbet` | 校验归属、金额、阶段及原请求摘要；在权威资金端执行第 3 节的扣费或结清，保存可查询回执 | 将网络错误转成奖池不足；在 `settle` 再扣一次 `debit` |
| `getSlotbet` | 按完整幂等键查询权威交易及原始回执，包括已拒绝交易 | 用余额变化、ES 是否有记录、读副本延迟或 Redis 键缺失推断 `NOT_FOUND` |
| `slotHistory` | 按可信身份、游戏、币种和开局时间查询 `go_gp_settlement`，分别返回整局详情或同范围聚合 | 返回未完成局；将 `paid` 与 `settle` 算成两局；按当前列表页统计总额 |

### 7.2 资金端事务边界

1. **先查幂等键。** 同键同摘要返回首次回执里的余额，而非当前余额。不同摘要视为冲突，不允许覆盖原凭证。并发请求由权威端唯一约束或同等机制串行化，不能只靠 Node 的玩家锁。
2. **校验归属和金额。** 校验玩家属于该代理、游戏和币种有效，`record` 与请求身份一致。扣费、派奖、预占和退差必须为非负整数分，原下注必须大于零。资金端校验转账条件，不重新开奖。
3. **处理 `paid`。** 在同一权威事务内分别核对玩家可用余额是否达到 `debit`、奖池可赔付额度是否覆盖 `payout + reserve`。余额或奖池不足时记录确定拒付的结果，资金变动为零。成功时扣一次原注、派首把、锁定预占并写凭证。`complete=true` 的单把局不应留预占，也不应等待 `settle`。
4. **处理 `settle`。** 读取该局已成功且未结清的 `paid` 凭证，核对原下注和剩余预占。必须满足 `complete=true`、`reserve=0`、`payout + refund` 等于原预占。只能消耗一次原预占，同时记入玩家剩余奖金和结清凭证。没有原凭证或金额不符时拒绝变更并告警，不得另开付费局。
5. **提交后返回。** 资金状态、预占和对应幂等回执必须在同一个权威写入边界确认。若钱包与 data-center 分属不同进程，以资金端可查询的交易结果为准；不能把本地事务当作远端已提交的证据。状态不明时返回待确认或服务错误，不得猜测成功或拒付。
6. **写一次最终历史。** 只对首次完成的交易生成统一结算注单，`log` 采用该提交的完整 `record`。资金操作重放只返回原凭证，不重新投递报告。遵守项目的 ES 写入策略：失败记录日志，不重投，不因报告失败撤销、重放或阻塞资金确认。不要在 MySQL 再建一份历史原文库。

### 7.3 可直接对照的回执示例

下例展示 `getSlotbet` 的业务对象，省略 gRPC 外层序列化。示例为测试身份，不包含会话或存储凭证。

```json
{
  "userId": 21, "agentId": 7, "currencyType": "PGC", "gameId": 48,
  "roundId": "2133467651979083264", "phase": "paid"
}
```

只有权威端确认该键不存在时，才返回以下对象。`digest`、`code`、`cents` 必须**省略**，不能填空字符串、零或 `null`。

```json
{
  "userId": 21, "agentId": 7, "currencyType": "PGC", "gameId": 48,
  "roundId": "2133467651979083264", "phase": "paid", "status": "NOT_FOUND"
}
```

若已提交，改为 `status="COMMITTED"`，并带上 `code=0`、原 `digest` 及首次提交后的整数分余额 `cents`。若是明确未扣款的拒付，改为 `status="REJECTED"`，带上原 `digest`、业务 `code`，省略 `cents`。Go 端不要把嵌套 JSON 解码成无序映射后再自行重排字段生成一个不同的摘要。

### 7.4 新增游戏或 RPC 字段时改哪里

| 变化 | 应修改的位置 | 兼容性要求 |
|---|---|---|
| 新增游戏且资金语义不变 | `src/games/<目录>/` 的规则与 `genRecord`、HTTP 路由及对应回收入口 | 复用 `SlotsRpc`，不按游戏创建新的资金或历史操作。核对该游戏的完成条件；当前 48 的末把判断是 `nst=1`，不可直接推广到不同状态机 |
| 新增共用查询字段 | `src/rpc/types.ts`、`dev.ts`、`prod.ts`、Go 查询及合同测试 | 影响结果的筛选字段必须进入缓存键，列表和汇总使用相同过滤条件 |
| 修改扣费阶段或资金字段 | 上述合同、`src/session/rounds.ts`、Go 权威事务和凭证查询 | 先让后端兼容旧请求与旧摘要，再切换 Node。无法兼容时关闭新付费、排空在途局后维护发布 |
| 新增选择玩法 | 玩法规则、选择协议、预生成与恢复逻辑、分支金额测试 | 明确默认选择、截止时间、预占上限和退差。48 不增加相关路径 |

## 8. 联调和上线

仓库根目录执行：

```sh
npm run dev
node --import tsx slots/src/games/sxlm_48/logicTest.ts
npm test --workspace=slots
npm run typecheck
```

`npm run dev` 等日志服务就绪后同时启动大厅和 slots 等业务进程。从大厅进入电子游戏，或打开 [48 本地试玩](http://127.0.0.1:11042/48)。hall 从 `static/client/slots` 提供页面、`common`、`shared` 和 `loader`，并把同源 `/web-api/`、`/game-api/` 请求转给 slots。渲染电子入口 HTML 时，hall 在开发和生产环境都注入 API 入口改写与防毒脚本。API 入口由 `public.slots_api_url` 配置（任意 http(s) origin）；不填时使用页面同源。入口脚本把所有 `/web-api/`、`/game-api/` 请求统一改到该入口，不再推导或生成 `api.` 子域名。本地参数规范化、GO loader/品牌补丁和启动诊断由 `cache/client-web/slots.ts` 只在开发环境注入，不进入生产包。默认 `127.0.0.1:9748` 只提供业务接口，不再提供页面。

`logicTest` 只接入内存检查点，用历史盘面逐把重算，不连 Redis、不调用钱包、不因奖池重抽。跨实例集成测试使用临时 Redis，可用 `GOGAME_TEST_REDIS_SERVER` 指定本机 `redis-server` 可执行文件；无可执行文件时这部分测试跳过。

电子服务可以独立启动：开发用 `node --import tsx slots/src/boot.ts`，Docker 用 `docker compose up -d slots`。不要和已启动的同端口进程重复运行。只有 hall 对浏览器提供页面，单独启动 slots 不会提供试玩页。

同源转发只在开发环境由 hall 提供。生产环境将 `/web-api/` 和 `/game-api/` 直接从 nginx 转给 slots，保留路径、Host 和 Cookie，关闭自动重试。静态页面和 `op=45` 仍由 hall 提供，入口 HTML 由 hall 渲染并注入 API 入口改写（`public.slots_api_url`，缺省同源）和防毒脚本；生产环境不重写签发 URL 参数，也不注入开发壳脚本。Docker 跨机网关设置见 [网络与端口](../../doc/Docker部署.md#1-网络与端口)。

正式 `op=45` 的签发接口为 `gateway.getSlotsGameUrl(userId, gameId)`。大厅先验证目录和登录身份，再返回签发方提供的完整 HTTP(S) URL，不重写签名参数。签发服务尚未接入时返回 `msgCode: 503`，不能用开发 `ot=local` 替代。接入时核验正式会话、网关 Host 和数字游戏入口，不再使用旧资源端口或 `/elec/` 路径。`slots_paid_enabled` 只控制新付费局，不控制进程启动或已有交易的回收。

正式联调应使用隔离测试账户和奖池，逐项对照钱包流水、预占、资金凭证和历史，而不是只看 HTTP 200。

### 8.1 公共入口注入、防毒与试玩弹窗

大厅渲染 `/<id>/index.html` 和 `/slots/<id>/index.html` 时统一注入两段脚本，开发和生产一致：

- **`slots-api-origin`**：把 `/web-api/`、`/game-api/` 请求改写到 `public.slots_api_url` 配置的 origin；未配置时使用页面同源，不再根据当前 host 推导或生成 `api.` 子域名。只改请求 URL，不改请求体、会话、签名或其他路径。
- **`slots-poison-guard`**：内联去掉注释后的 [`static/client/slots/common/slots-poison-guard.js`](../../static/client/slots/common/slots-poison-guard.js)。初始化期间丢弃导出客户端内嵌 `opus` 反调试逻辑的延迟事件监听与 `opusAudio` 监听，用 accessor 锁定 `dispatchEvent`、`setScale`、`renderer.render`、`Scheduler.update`、动画/动作等目标；全部目标就绪后定时器停止，仅 `Object.defineProperty` 失败时保留低频恢复兜底。不改 `static/client/slots` 下的混淆 bundle，也不改协议、钱包或交易状态机。

试玩模式提示（`General.DemoMessage`）来自公共页面框架，现有两套共享版本：24、60 使用 `static/client/slots/shared/e02b9bf0d2/51353bae0e.bac06.js`（`m9O()` 计数、`m0a()` 弹窗、`K3D` 回调），其余 24 款使用 `static/client/slots/shared/b4d9192613/321ac46ae6.93302.js`（`y48()` 计数、`F0t()` 弹窗、`onDemoCountReachedCallback`），流程相同：随机 20~40 次 Spin 后在同一同步调用链先 emit `Game.StopAutoplay`，再通过 `shell.getGameContext().emit("Alert.Show", payload, done)` 请求 DOM 弹窗（`.alert_holder`，不是 Cocos 弹窗）。`slots-poison-guard` 在 `guardGameContext()` 中包装 `getGameContext().emit`：当 `type === "Alert.Show"` 且 `payload.content` 匹配当前语言 `General.DemoMessage`（另保留中文/英文文案回退匹配）时，不转发事件，UI 不创建任何 DOM，异步调用 `done({ response: 0 })` 执行第一按钮（继续/Continue）的原始回调；`Game.StopAutoplay` 延迟到微任务转发，若同一同步链随后出现试玩 `Alert.Show` 则取消并累加 `window.__slotsDemoStopAutoplaySuppressed`，否则照常转发（手动停止可用）。不依赖混淆函数名，两套框架都生效；其他事件、普通 `Alert.Show` 原样转发。

不要直接修改该 bundle 内部：在外层 IIFE 内修改 `m0a`（改弹窗调用、直接删除弹窗或仅插入分号）都会触发完整性校验，客户端停在 `加载资源失败，系统正在重试... [0%]`；仅在文件末尾（IIFE 外）追加空白、分号或注释仍可加载。`webcrack` 去混淆后回编会改写大量函数文本，同样无法通过校验。除非另行绕过完整性校验，应保持 `51353bae0e.bac06.js` 原字节（MD5 `57f58016196a7c9c11cba562708a07c9`），由公共入口脚本在运行时处理。详细排查与验证证据见 [slots 卡死问题](../../doc/slots卡死问题.md)。

验证记录（2026-12-29）：中英文真实浏览器强制触发试玩弹窗各 1 次 Spin，均 `dismissed=1`、`alert=0`、`phase=idle`、`demoDom=[]`；普通 `Alert.Show` 不受影响。60 自动旋转面板选 `1000` 后，强制 demo 第 1 把触发时 `dismissed=1`、`suppressed=1`、`alert=0` 并继续到第 3 把；不强制计数自然跑到第 33 把触发时为 `dismissed=1`、`suppressed=1`、`alert=0`，自动旋转继续到第 35 把；随后手动 `emit("Game.StopAutoplay")` 仍触发 `Game.AutoplayStateChanged Stop`。2026-12-30 改为同链延迟转发后复验：60 强制 demo 第 2 把触发（`dismissed=1`、`suppressed=1`、`alert=0`）继续到第 4 把，手动停止仍触发 `Game.AutoplayStateChanged Stop`；旧框架 48 选 `1000` 自动旋转，第 26 把自然触发（`dismissed=1`、`suppressed=1`、`alert=false`）继续到第 28 把，手动 `Game.StopAutoplay` 监听 `immediate=0 → after=1`。相关单测 `test/slots/slot-poison-guard.test.ts` 等 73 项通过，`npm run typecheck`、`npm run build:prodJs` 与 `npm run build:prod` 通过；生产入口 HTML 含 `slots-poison-guard`、`slots-api-origin`，不含开发壳脚本。

按[部署文档第 10 节](../../doc/部署文档.md#兼容玩法按局发布)批量覆盖兼容业务产物。配置或工具变化影响引用它的玩法，公共基类变化影响所有玩法。文件事件防抖后切换，新请求和下一批回收使用新处理器，已受理请求不换版，免费续转仍读取原局预生成结果。入口、依赖关系、协议和常驻模块变化或不能兼容旧局时，先排空在途责任再维护发布。

| 验收场景 | 通过条件 |
|---|---|
| 两实例并发提交同一前驱 | 相同盘面与局号，只有一笔成功扣款 |
| 第 50 次重试成功或全部失败 | 含首次最多 51 个候选；失败候选无扣费、无预占、无最终历史 |
| 付费前已知玩家余额不足 | 直接返回 `INSUFFICIENT_BALANCE`，不开盘，`doSlotbet` 调用 0 次 |
| 预检通过但实际扣款时余额不足 | 首次 `doSlotbet` 返回 `REJECTED/code=9` 后立即报错，不重试、不补扣、不新增历史，原盘面不变 |
| 首把或末把已提交但回执丢失 | 另一实例查得原回执，资金和注单均不重复 |
| 退出后满 5 分钟 | 使用预生成余下结果结清，未手动播放的把也纳入历史，预占归零 |
| 历史跨页和身份隔离 | 列表按局分页，汇总不随页号变化；不同玩家、代理、币种或游戏不能互读 |

先配置 Redis、data-center 和 lottery 服务发现、存储凭证及 `wallet.mode=online`。资金合同、持久化状态或常驻入口变动需要维护发布。验收完成后才可在正式配置中开启 `slots_paid_enabled`。回滚时先关新付费，保持回收进程和旧交易查询可用，确认无在途资金责任后再撤下不兼容版本。
