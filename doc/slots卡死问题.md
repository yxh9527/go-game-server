# slots 本地试玩卡死问题

本文记录当时的复现、修复和验证结果，游戏编号与覆盖数量不是当前上线清单。hall 提供试玩页面和静态资源。开发环境使用本地代理，生产环境由 nginx 直连 slots。当前接入范围见 [slots 说明](../slots/docs/slots.md)。

## 当前处理与回归

- 从开发大厅「电子」进入，客户端运行在大厅的游戏 iframe 内。出现「开始」时，本地壳用独立的 Cocos 节点检测事件能否送达，不触碰 Spin。曾实测 `idle` 状态、按钮可用、引擎已认领触点，但 `Node.dispatchEvent` 返回 `false`，`touchend` 没有到达按钮；这与下面记录的 `setup` 未完成是两种故障。
- 本地大厅只在启动派发不可用、或离开开始页后仍停在 `setup` 超过 6 秒时自动重新挂载游戏，最多两次。重进不代点开始、不重发 Spin。进入后输入失效、或 v2 无奖主局已结束却仍停在 `prize` 超过 30 秒，可选择「继续等待」或「重新进入」。重进可能结清当前局，不替玩家自动操作。原版静态包和正式入口不受这项开发适配影响。
- 金龙送宝的 `invalid int 32: undefined` / `invalid int 32: object` 是另一类服务端错误。当前每列首格独立生成，倍率使用倍率表；旧局缺失符号只在重连展示修复，不重开、不改原资金或历史。v4 所有候选在付费前先验证能否编码。
- 少林足球、赏金女王和阿拉丁神灯有玩家选择阶段，选择局重进保留原进度。不能将等待选择、连消或长派奖一律当作无响应，更不能用空格或合成请求代替点击验收。
- 启动 `npm run dev` 后执行 `node --import tsx test/browser/check-slots.ts`，也可在末尾指定编号，如 `48 54 87 1451122 1695365`。需要有头 Chrome 和 `playwright-cli`。每款从大厅进入两次，按实际画布坐标点击，记录回包、回闲、异常及截图，输出目录见控制台。特殊选择和异常快照由 `test/slots/choices.test.ts`、`test/slots/dragon.test.ts` 确定性覆盖。

## 早期故障记录
## 现象

- 打开本地游戏（最初在 54 赏金船长复现）能进入游戏界面，余额、下注和盘面显示正常，但 **Spin 按钮点击无反应**。
- 卡住时页面没有 JS 报错；DOM 鼠标/触摸事件能到达 `<canvas id="GameCanvas">`。
- 检查 Cocos 场景：Spin 按钮控制器 `spin_button_controller` 处于初始态（`od=false`、`pd=false`、`hd=false`），触摸回调要求 `this.sd && this.od`，因此点击被忽略；空格键仍可触发 Spin。
- 刷新页面、关闭重开或重启 `slots` 服务后恢复。

## 复现步骤

1. 启动本地开发服务：`npm run dev`。
2. 打开游戏 54：`http://127.0.0.1:11042/54`，点击“开始”。
3. 点击 Spin，直到出现连消/免费阶段（响应 `nst != 1`，例如 54 返回 `nst=4`）。
4. 在客户端把该局后续 Spin 发完之前刷新、切页或关闭。
5. 再次打开同一游戏：`GameInfo` 返回该局中间态（`nst != 1`），客户端卡住，Spin 按钮无法点击。

HTTP 侧最小复现：

- 同一会话连续 `Spin`，直到某把返回 `nst=4`；
- 不再发送后续把，直接请求 `/game-api/<slug>/v4/GameInfo/Get`；
- 修复前返回 `st=1, nst=4` 的中间态；修复后返回 `nst=1` 的结清终态。

## 根因

`slots/src/session/rounds.ts` 中 `Rounds.play(user)` 在无请求（GameInfo）时直接把当前状态交给 `gameInfo(cents, last)`：

- 如果 store 里存在未完成的 `Active` 局（付费 Spin 已预生成完整连消/免费把，但客户端只消费了前几把），`last` 是当前游标的**中间态**（`nst != base`）。
- 只有 5 分钟到期或后台 `sweep()` 才会按 `settle` 结清；刷新/重连本身不会结清，也不会丢弃 active 局。
- 客户端初始化只接受终态 `nst=base`；拿到中间态后按钮状态机没有进入可交互的 idle 状态，表现为 Spin 按钮点不动。

这也解释了“像缓存问题”：

- 开发环境 `slots` 使用进程内 `MemoryStore` + `DemoWallet`（`slots/src/rpc/index.ts` dev 分支），**不使用 Redis**；重启服务清空内存后恢复。
- 生产环境同类未完成局保存在共享 Redis 中；清浏览器缓存或重启进程不会清掉它。应走正常结算和恢复流程，不能直接删除资金状态。
- 本地 Docker `my-redis`（6379）中的 971 个 key 与本地 slots dev 无关，不要用 `FLUSHALL` 清理。

## 修复

- `slots/src/session/rounds.ts`
  - 抽出 `settleActive(round, save)`：把预生成剩余把按当前时间走完，构造 `settle` 资金动作并提交结清，供到期回收与 GameInfo 重连共用。
  - `Rounds.play(user, request?, options?)` 增加 `options.settleActive`：无请求且开启时，先结清 active 局再返回终态。
  - `recover()` 的到期分支改为复用 `settleActive()`。
- `slots/src/http/games.ts`
  - `defineGame` / `defineLegacyGame` 的 `info` 调用 `rounds.play(user, undefined, { settleActive: true })`。
  - `balance` 查询仍调用 `rounds.play(user)`，避免钱包查询误触发结清。
- 所有接入 `createGameEntries` 的 v4 游戏与 60 legacy v2 共用 `GameInfo` 路径，因此该修复统一覆盖全部 25 个可开发游戏（24 无数据不做）。
- 另发现原版客户端在快速刷新/打断后存在极低概率的初始化竞态：TSM 仍停在 `setup`，UI 已进入 `IdleState`，`QM/od/pd` 保持 false，Spin 按钮不可交互；刷新可恢复。自愈 watchdog 现由 hall 的本地开发壳 `cache/client-web/slots.ts` 注入：离开开始界面后若 TSM 停在 `setup` 超过 6 秒，自动刷新一次（15 秒节流，`sessionStorage` 记录），避免用户面对不可点击页面。

## 验证

- HTTP 复现/修复验证：
  - 54：`Spin` 得到 `nst=4` → `GameInfo` 返回 `nst=1` → 下一把 `Spin` 返回 200。
  - 74、75、84、87、117、1879752：同样验证到 `mid_nst=4 → gi_nst=1`；98 在 40 次内未触发连消，未命中该样本。
- 浏览器逐游戏验证：除 24 外全部 25 个游戏打开、点击开始并实际 Spin，均返回 200；60（legacy v2）与 75（小写 `/v4/spin`）特殊路径均通过。
- 54 快速刷新/打断连消压力测试：修复后绝大多数通过；个别次出现原版客户端 TSM `setup` 初始化竞态，刷新恢复；本地壳 watchdog 已覆盖该场景并验证会自动刷新（`sessionStorage` 写入 `slots-recover:/54/index.html`）。
- `npx tsc --noEmit` 通过。

## 排查备注

- 曾怀疑换皮/弹窗 mask 影响：检查 `static/client/slots/common/go_brand_patch.js` 与 `#zsg-md-listfail`，卡住时无 `.show` 弹窗，`multi-dock.js` 的全局点击拦截未生效；点击事件能到达 canvas，排除 DOM 层拦截。
- 也排除了浏览器缓存：问题在服务端 store 中保留未完成局；刷新页面不会清掉 active 局。
