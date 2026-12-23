---
name: slot-autospin
description: 在已打开的浏览器页面里挂机跑 PG 电子老虎机,并把每一把下注历史完整抓下来。技能自带记录器脚本,按页面真实流量认 protobuf 类型再合成 spin 请求,边转边收 BetHistory、用 sid 核对一条不缺、结束时补收尾巴,可导出 JSON。用于挂机攒测试数据、验证历史是否真缺,以及排查「历史比局数少」。135(wild-bounty-sd)是已验证的实例,其他 elec 游戏同样适用。
---
# 老虎机挂机(通用于 elec 游戏)

技能自包含,只需要一个已打开的浏览器页面(`playwright-cli` 会话):

```
.codex/skills/slot-autospin/
├── SKILL.md
└── scripts/
    ├── autospin.mjs         # 全部命令
    ├── msg-recorder.js      # 唯一记录器
    └── msg-recorder-config.json # 按游戏编号配置特殊协议
```

已打开的页面直接复用;要新开就用 `playwright-cli` 直接开,把 `session` 名字传给下面每条命令:

```bash
# 线上现成 URL:直接 headed 打开,不要经过 open-url
playwright-cli -s=<name> --raw open --headed '<线上 URL>'
```

脚本自己打开页面时（`open` 命令、`farm` 刷新恢复）会通过 CDP `Browser.setWindowBounds` 把真实浏览器窗体宽度设为 500，高度保持当前值；不调用 `setViewportSize`，也不改页面视口缩放。
手动用 `playwright-cli open` 打开的页面，挂机准备阶段也会补设为 500 宽。

`open-url` 只在打开本地构建、或确实需要它补的 `testOnline=1` / 关 web security / 去 `debugger` 时用;
线上带 `ot` 的地址直接用上面的命令即可。

**必须 headed。** 无头模式有两个硬伤:面板看不见,等于盲跑;而且无头很容易被设备检测拦下,
页面卡在加载、`cc` 不起来、`hasSpinTypes` 永远为假。`status` 会读 `navigator.userAgent`
和无头标记,发现是无头就在 stderr 打警告——看到这条警告先换 headed 再挂机。

```bash
bun ./.codex/skills/slot-autospin/scripts/autospin.mjs inject  --session <name>
bun ./.codex/skills/slot-autospin/scripts/autospin.mjs status  --session <name>
# 自动挂机到目标局数；出错会保存数据、刷新页面并继续
bun ./.codex/skills/slot-autospin/scripts/autospin.mjs farm    --session <name> --rounds 1000
```

`farm` 默认 `--rounds 1`,保证至少保存 1 局数据后才结束;需要多少就传多少,
比如 `--rounds 1000`、`--harvest 1000`。默认输出 `slots/testData/<gid>.json`,
实际文件名按序号递增为 `<gid>-1.json`、`<gid>-2.json`……。
游戏服务器报错/停止时会先把当前历史收一遍并按序号保存,然后刷新页面、重新注入记录器、
补点一次转轴,再继续挂到目标局数。

无人值守挂机用 `farm`,它自带定时检查和自动恢复:

```bash
# 无人值守示例：挂到累计 1000 局，每分钟打印健康检查，卡住 2 分钟就刷新恢复
bun ./.codex/skills/slot-autospin/scripts/autospin.mjs farm \
  --session <name> --rounds 1000 --out slots/testData/135.json \
  --url '<线上 URL>' --max-restarts 200 --check-seconds 60 --stall-seconds 120
```

- 每 `--check-seconds`(默认 60 秒)输出一次进度与健康检查;`--stall-seconds`(默认 120 秒)
  内 `rounds/spins/历史条数` 都没有变化就判定卡住,停止→收历史→保存→刷新恢复。
- 每 `--report-seconds`(默认 300 秒)汇报合并进度 `xxxx/<--total>`(默认 10000):
  扫描 `<out>` 同系列已有 dump 文件,再合并当前页面内存的历史库,按 `tid` 去重计算。
  独立定时汇报也可以直接跑:
```bash
bun ./.codex/skills/slot-autospin/scripts/autospin.mjs monitor \
  --session <name> --out slots/testData/135.json --total 10000 --interval 300
```
- 游戏服务器报错/停止时先把当前历史收一遍并按序号保存,然后刷新页面(会话丢失或页面空时用
  `--url` 重新打开)、重新注入记录器、补点一次转轴,再继续挂到目标局数。
- 处理 `beforeunload` 弹窗时先 dismiss 保住页面内历史并保存;恢复刷新用 close + open 重开
  标签页,不会触发「重新加载此网站？」弹窗,也不会被 modal state 卡住。
  不会因为历史暂时没收齐(免费/连击局未结算)而停止。
- 请求超时/网络波动/网关 5xx 不停止挂机:记录器按瞬时错误处理,等待约 3 秒后重试下一把;
  收历史超时也只记未完成并继续,不会把挂机停掉。farm 的 `--stall-seconds`(默认 120 秒)
  仍作为真正卡死时的兜底恢复。
- 只有成功落盘的那一轮局数才计入 `--rounds`;保存失败的局不计入目标,恢复后会补挂,
  避免最后总数凑满但数据缺一截。
- `--interval` 是状态轮询间隔(默认 2 秒),`--max-restarts` 限制连续恢复次数。

脚本自己挑游戏 frame:优先 `*/index.html` 且带 `cc`/`shell`/`__ELEE_REC` 的那个,
外面套大厅(lobby)也没关系。

`inject` 始终注入唯一的 `scripts/msg-recorder.js`。它按页面 URL 识别游戏编号(先看
`/<gid>/index.html`,其次查询参数 `gid=`),再从 `msg-recorder-config.json` 读取该游戏的特殊协议配置。
`--recorder <path>` 仍可强制使用外部记录器;协议配置仍按页面游戏编号选择。

需要玩家手动选择特殊玩法的游戏由 `pick` 配置描述（`--pft` 传对应档位，默认 `random` 在合法值里随机）：

| 游戏 | 触发（响应） | 选择请求 | 字段（号） | 发送值范围 |
| --- | --- | --- | --- | --- |
| 84 赏金女王 | `nst=3` | `v4/Spin/Bonus` | `pft`（41） | `0`/`1`/`2` = 20 次（x1/x2/x3/x5）、10 次（x3/x6/x9/x20）、5 次（x6/x12/x18/x40） |
| 85 阿拉丁神灯 | `nst=3` | `v4/Spin` | `uft`（41） | `0`/`1`/`2` = 12 次全高赔付、8 次移动百搭、5 次递增倍率 |
| 67 少林足球 | `nst=31` | `v4/Spin/Free/PlayerSelection` | `ps`（41） | `2`/`3`/`4`/`5`/`6` = `PLAYER_1..PLAYER_5`（4/6/8/10/12 次免费旋转） |

其他游戏不配置 pick 时只走普通 `Spin`。

## 换游戏只是换个编号

游戏由 URL 里那一段编号决定,本地就在同名的同级目录:

| | 135 | 换成别的 |
| --- | --- | --- |
| 线上页面 | `https://<host>/135/index.html?ot=…&btt=2&or=…` | 把 `135` 换成 `106`/`54`/… |
| 本地构建 | `static/client/elec/135/` | `static/client/elec/<编号>/`(`static/client/elec` 下一个游戏一个数字目录) |
| 协议文档 | `slots/docs/135-协议.md` | `slots/docs/<编号>-协议.md` |

脚本只按 URL 中的游戏编号读取协议配置,并挑 `/index.html` 且带 `cc`/`shell`/`__ELEE_REC` 的 frame。
换游戏 = 换 URL 的编号;有特殊请求时只需维护配置文件。

## 换游戏要核对什么

记录器不认签名 hash(hash 随构建变),主要按 **protobuf 类型里的字段名** 认报文。
通用流程放在唯一 `msg-recorder.js`;特殊请求路径、触发响应字段、请求字段名/编号及合法值
集中在 `msg-recorder-config.json`,不要再复制记录器脚本。真正跟游戏相关的检查项如下:

| 项 | 通不通用 | 换游戏时怎么确认 |
| --- | --- | --- |
| 端点、请求头 | 通用 | 从真实请求抄,记录器自动学 |
| protobuf 类型 | 通用 | 从真实流量学;没学过 `start` 会拒绝 |
| P4 `pos`(插入位) | **每游戏实测** | 记录器用真实 `(protobuf, wire)` 反解标定,不写死 |
| 请求字段(`id` 链、下注额、档位) | **需要看协议** | 见各游戏的协议文档,如 [slots/docs/135-协议.md](../../../slots/docs/135-协议.md) |
| 收历史的行阈值 | **跟窗口大小走** | 135 的窗口是 50 行,阈值 45;其他游戏用 `--rows` 传或先量一次 |
| 停止/免费的状态码语义 | **按游戏** | 135:`st=1` 付费、`4` 连击、`21/22` 乘数分段 |

135 的结论(50 行窗口、45 行阈值、`pos=9`)是实测出来的,不要直接套到新游戏上;
新游戏先跑 100 局,看 `coverage.lost` 是否为 0。

## 必须先手动转一把

记录器靠真实流量认请求/响应类型和 `pos`。若 `status` 里 `hasSpinTypes` 为假,`start` 直接拒绝:

```
{ "started": false, "reason": "还没抓到 Spin 请求/响应类型:先在游戏里手动转一把" }
```

点一次转轴:

```bash
cat > /tmp/arm.js <<'EOF'
async page => {
  const f = page.frames().find(fr => fr.url().includes('/index.html')) || page.mainFrame();
  const box = await f.locator('canvas').first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.89);
  return 'clicked';
}
EOF
playwright-cli -s=<name> --raw run-code --filename=/tmp/arm.js
```

## 命令

 | 命令 | 作用 |
 | --- | --- |
| `open <url>` | headed 打开页面，并把浏览器窗体宽度设为 500 |
 | `inject` | 注入/热替换记录器,不丢数(详见下面「热更新」一节) |
| `status` | 局 / spin / 已入库条数 / 对账 / 停止原因 / 最近错误码 |
| `start` | 开始挂机,默认 `--rounds 1`、`--harvest 0`(不限);按需传 `--rounds N --harvest N`,默认先清计数,`--keep` 保留 |
| `farm` | 无人值守挂到 `--rounds N`(默认 1)且至少保存 1 局;每 `--check-seconds`(默认 60s)健康检查,`--stall-seconds`(默认 120s)无进展自动刷新;服务器报错时收历史→保存→刷新/重开页面→继续 |
| `stop` | 停,数据保留(会等手上那一把落地) |
| `clear` | 清报文 + 计数 + 对账口径(已入库的局不清) |
| `harvest` | 立刻拉一次最近窗口并核对 |
| `dump <out.json>` | 全量导出当前已入库的局,`--chunk 200` 分片拉;文件名按序号递增,不覆盖旧文件 |
| `monitor` | 定时汇报总进度 `xxxx/10000`（默认每 300 秒）;合并本地 dump 文件与页面内存里的历史库并按 `tid` 去重;`--once` 只报一次 |
| `watch` | 每 10 秒打一行进度,直到停 |

常用参数:`--rows`(每攒多少行收一次,默认记录器自己的 45)、`--pause-ms`(收完歇多久)、
`--delay-ms`(两把之间的最小间隔)、`--recorder <path>`(改用别的记录器,例如仓库里正在改的那份)。

`dump --kind messages` 导原始报文(最多 5000 条),排查解码问题用。

## 为什么按「行」收,不按「局」

历史接口只回最近一个**固定行数**的窗口(`bd[]`,一个 spin 一行),不是「最近 N 局」。

- 135 实测窗口 50 行,平均一局 1.68 行,带连击单局可到 19 行,所以 50 局 ≈ 84 行 > 50,
  **等满 50 局再收一定丢**;实测 62 把之后窗口里最老的是第 12 把,补不回来。
- 于是按行数收:攒满 `窗口 - 余量`(135 是 45 行)就拉一次,拉完歇一下继续转。
- `autospin` 结束(到量/手动停)时**补收一次尾巴**:最后一局之后不再有周期收历史,
  不收这几行就永远缺。135 实测 100 局,尾巴 10 行全靠这一步补回。

## 什么算「收齐了」

判据是**唯一编号**,不是行数:

1. 自己转出去的每一把 `sid` 都要能在库里找到(`bd[].tid == sid`)。
2. 当前还没结算的那一局整体排除——它本来就不在历史里。
3. 只有窗口内的行可能被服务端挤掉,更早的缺是既成事实,记 `lost`,不算挂机错误。
4. 辅助校验:抓到行的下注额之和 >= 汇总总下注额,且最新一局的 `tid` 已在列表里(后端落库有延迟)。
5. 没收齐就等 3 秒重拉,最多 5 次;仍不齐不停挂机(可能免费/连击局还没结算),下一轮继续核对;
   服务器报错时先抓一次历史再停,`farm` 会自动刷新页面继续挂机。

`status.coverage` 直接给结论:

| 字段 | 含义 |
| --- | --- |
| `spun` | 本次会话转出的、可核对的把数 |
| `stored` | 其中已在库里的 |
| `missing` | 还没在库里的 = `pending + lost` |
| `pending` | 还没到收历史阈值的尾巴,**正常**,等下一轮收 |
| `lost` | 收过之后仍然没有的,**这才是真丢** |
| `missingSids` | 真丢的那些 sid(最多 20 个) |

验收只看 `lost == 0`,不要看 `missing`。

## 失败对照

| 现象 | 原因 |
| --- | --- |
| `未注入记录器:先跑 inject` | 页面刷新过,或记录器被替换了 |
| `autospin 已经在跑` | 上一轮没停,先 `stop` |
| `还没抓到 Spin 请求/响应类型` | 刷新后还没真实转过一把 |
| 面板中文是乱码 | 注入时没按 UTF-8 解 `atob`;脚本已用 `TextDecoder` 处理 |
| `协议错误 SERVER: failed to verify jwt` | 试玩会话过期,**刷新页面重新 inject**,重试没用 |
| `Tool ... does not handle the modal state` | 页面挂着 `beforeunload` 弹窗。**别 accept**:接受等于卸载页面,页面内的历史库一起没掉 |
| 历史比局数少 | 看 `coverage.lost` 与 `harvestTrace()` 的每次记录 |

## 热更新:改记录器不用重开浏览器

改了 `msg-recorder.js` 或 `msg-recorder-config.json` 不要刷新页面、更不要重开浏览器——页面里的历史库在内存里,
一刷新就没了。走热替换:

```bash
# 检查唯一记录器语法
node --check .codex/skills/slot-autospin/scripts/msg-recorder.js

# 热替换
bun ./.codex/skills/slot-autospin/scripts/autospin.mjs inject --session <name>

# 对账:计数、已入库的局、拿到的类型都该原样还在
bun ./.codex/skills/slot-autospin/scripts/autospin.mjs status --session <name>
```

### 靠什么做到不丢数

| 机制 | 位置 | 作用 |
| --- | --- | --- |
| 实例令牌 | `window.__ELEE_REC_TOKEN` vs 闭包里的 `INSTANCE_TOKEN` | 旧的包装函数还挂在原型链上,但 `record()` 一看令牌不是自己就直接丢,同一份报文不会进两次 |
| 挂钩去重 | `__elecRecorderToken` 挂在原型/函数上 | 新副本能重新挂钩,不会被「已经挂过了」挡住 |
| 状态交接 | `handover()` / `restore(snapshot)` | 局数、spin 数、`atk`、`url`、`pos`、协议类型、`lastSpins` 阈值、**已入库的局**全部接过来 |
| 面板重建 | 注入时先摘掉 `#elec-msg-recorder-controls` | 不会叠出两块面板 |

`inject` 会先 `handover` 旧的,注入完再 `restore`。老副本如果没有 `handover`,
退回只带 `store`(已入库的局),计数从头算——所以升级到带 `handover` 的版本是最后一次「掉计数」。

### 热替换前必须先停挂机

脚本已经替你做了:注入时发现旧实例 `running` 就先 `autospinStop()`,返回里的
`stoppedPrevious: true` 就是这么来的。原因是旧的 `autospin` 循环活在旧闭包里,
它照样往后发 spin,但记录已被新实例接管——那几把就成了永久空洞。
看到 `stoppedPrevious: true`,替换完记得重新 `start`。

### 热替换验证清单

- `status.headless` 为 `false`(见上面的「必须 headed」)。
- `status.hasSpinTypes` 还是真,`url` 还是那个 Spin 端点。
- `harvest.groups` / `bets` 不小于替换前(交接成功的硬证据)。
- 面板中文正常、只有一块面板。
- 新加的接口出现在 `inject` 返回的 `api` 数组里。
- 替换前先停过挂机的话,`coverage.spun` 从 0 开始是正常的:它是**本会话**口径,
  `allSids` 不做交接。

### 别做的两件事

- **不要 accept `beforeunload` 弹窗**:接受等于卸载页面,页面里的历史一起消失。
  遇到 `Tool ... does not handle the modal state`,先 `dump` 落盘再处理。
- **不要为了「干净」刷新页面**:想清零用 `clear`(报文+计数),已入库的局它不动。

## 数据只在页面里

已入库的局保存在页面内存,`clear` 不清它,但**刷新/关标签就没了**。长时间挂机要定期 `dump`:

```bash
bun ./.codex/skills/slot-autospin/scripts/autospin.mjs dump slots/testData/135.json --session <name>
# 已存在就递增成 135-1.json、135-2.json、135-3.json……，不会覆盖旧文件
```

结构:`{ gid, capturedAt, counts: { groups, bets }, verify, groups: [...] }`,`groups[]` 就是
历史接口的 `bh[]`(`bd[]` 为每把 spin),`gid` 标明是哪个游戏。

## 批量采集与批量汇报

批量调度用独立脚本 `scripts/batch.mjs`，不改变上面单游戏命令。它按 CSV 队列并发采多个游戏，
开始时把对应行写成 `doing`，采满 `--total` 条唯一局后写回 `DONE`、关闭该浏览器会话并自动补下一个。

```bash
# 5 个游戏同时采，从 CSV 的 65 开始，跳过 24/48/54/60 和已 DONE 的
bun ./.codex/skills/slot-autospin/scripts/batch.mjs run \
  --csv slots/testData/elec_game_names.csv --out-dir slots/testData \
  --logs-dir slots/testData/batch-logs --start-gid 65 --exclude 24,48,54,60 \
  --total 10000 --concurrency 5 --url-session spin48 \
  --check-seconds 60 --report-seconds 300

# 单独批量汇报/健康检查（只读，不重复启动采集；可 --once 或 --interval 定时）
bun ./.codex/skills/slot-autospin/scripts/batch.mjs monitor \
  --csv slots/testData/elec_game_names.csv --out-dir slots/testData \
  --logs-dir slots/testData/batch-logs --start-gid 65 --exclude 24,48,54,60 --once
```

- 并发槽位只属于 `--session-prefix`（默认 `spin`）+ gid 的会话；每个游戏开始前先清理同名残留会话，完成后关闭，不会无限开浏览器。
- 每个游戏的状态/日志在 `slots/testData/batch-logs/`（`<gid>.log`、`state.json`）；恢复时按 dump 文件去重后的唯一 `tid` 数计算还差多少局。
- `run` 每 `--check-seconds` 输出所有活跃游戏健康检查，每 `--report-seconds` 输出总进度与各游戏进度；子进程卡死或异常会重开重试。页面还在准备阶段且没转出 Spin 时会只读探测页面文本，出现“登录失败”会直接在健康检查里告警（写入 `state.json` 的 `pageAlert`，`monitor` 也能看到）。
- 新开/重开页面登录用 `--login-interval`（默认 15 秒）错峰，避免 5 个并发同时 `verifySession` 被服务端挡下；恢复只用关闭会话再重开，不执行 `reload`（避免 `beforeunload` 弹窗卡住）。
- 某个游戏连续 `--login-fail-skip`（默认 2）次健康检查仍登录失败时，跳过该游戏：CSV 状态写 `SKIP`、第 5 列 `原因` 记录原因（如 `登录失败（错误代码 …），连续 N 次检查仍失败，可能维护`），关闭该游戏浏览器会话，队列里下一个游戏自动补位；重启批处理不会重复采集 `SKIP` 行。`--login-fail-skip 0` 可关闭自动跳过。
- 个别游戏如果接口/特殊玩法/窗口行数不同，按需在 `msg-recorder-config.json` 增加 `pick`/`harvestRows`，或在 `--rows-map <gid=N>` 覆盖阈值；不用改 `batch.mjs` 的调度逻辑。

## 记录器

`scripts/msg-recorder.js` 是唯一记录器,由 `inject` 写进页面并挂到 `window.__ELEE_REC`。
它挂接 `XMLHttpRequest`/`fetch`/`WebSocket`,从真实报文学习 protobuf 类型,
提供 `autospin` / `harvest` / `coverage` / `harvestTrace` / `dump` 等接口,并显示状态面板。

游戏差异集中在 `scripts/msg-recorder-config.json`,按 URL 中的 gid 选配置。
pick 配置描述触发响应字段和值、选择请求路径、请求字段名和字段号、合法档位值及随机默认值
（84/85/67 见上表；67 的普通 Spin 与选择请求共用同一消息类型，故标 `sameRequestType: true`，按 payload 是否带 `ps` 区分）。
配置不包含时，记录器只发普通 `Spin` 请求。新增游戏协议差异时优先补配置；只有请求流程本身无法表达时才扩展唯一记录器。
