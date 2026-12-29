# 24 旺旺旺（Win Win Won） 协议

该游戏是 legacy `/v2/Spin` JSON 客户端：静态 bundle 不含 `Protoutils` / `@api` / `givenName` / `createProtoMessages` 装饰器，没有 protobuf 协议可导出，因此没有 `slots/proto/24.proto`。`generate_proto.mjs` 对该 bundle 报 `Expected one system payload and one transaction response; found 0 and 0`。

本文按 `static/client/slots/24/assets/main/index.4f85f.js` 经 `webcrack@2.16.0` 解混淆后的模块整理。关键模块：`WWWAPIClient`、`WWWSlotTransactionModel`、`WWWDataSource`、`SlotTransactionModel`、`SlotSystemModel`、`WinThresholdsModel`、`WWWSpinState`、`WWWResultState`、`WWWRefreshWorldHandler`、`WalletHelper`、`Main`。

## 1. 传输与包络

| 项 | 值 |
| --- | --- |
| Spin 端点 | `v2/Spin`（`WWWAPIClient.spin` 调用 `this.requestEngine("v2/Spin", p, cb)`） |
| 请求格式 | `application/x-www-form-urlencoded`；`common.js` 的 `isSpinUrl` 以 `v2/Spin?`（含 `/v2/spin?`）匹配 |
| 响应格式 | `application/json` |
| 成功响应 | 含 `dt` 且 `err == null`（`common.js`：`text.dt && text.err == null`） |
| 鉴权 / 公共参数 | 由 bvframework 的 `requestEngine` 附加；游戏模块只构造下表的业务字段 |

响应中 `dt.si` 是本次 spin 的事务数据，`WWWAPIClient.spin` 直接交给 `WWWDataSource.updateTransactionInfo(si)`；`SlotTransactionModel.updateTransactionInfo` 先处理公共字段，再调用 `WWWSlotTransactionModel.updateSlotGameTransactionInfo` 处理游戏字段。

## 2. `v2/Spin`

### 2.1 请求参数

`WWWAPIClient.spin` 构造的对象 `p`：

| 字段 | 值来源 | 说明 |
| --- | --- | --- |
| `cs` | `transactionModel.betSizeValue` | 下注金额 |
| `ml` | `transactionModel.betLevelValue` | 下注档位 |
| `bn` | `transactionModel.betNumber` | bet number（客户端当前注额选项） |
| `pf` | `Utils.getPlatform()` | 平台 |
| `id` | `transactionModel.transactionId` | 上一把 spin 的 `sid`（链） |
| `wk` | `playerModel.walletKey` | 钱包 key |

### 2.2 响应 `dt.si` 公共字段

`SlotTransactionModel.updateTransactionInfo` 读取，24、60 相同：

| 字段 | 模型属性 | 说明 |
| --- | --- | --- |
| `sid` | 无（`WWWAPIClient.spin` 回调直接读 `dt.si.sid`） | 本把 spin 编号；作为下一把请求的 `id` |
| `bl` | `playerModel.balance` | 本把结算后余额（`WWWAPIClient` 显式赋值） |
| `ml` | `BetRepository.betLevelValue` | 回显下注档位；同时被 `WWWSlotTransactionModel` 读取为 `multiplier` |
| `cs` | `BetRepository.betSizeValue` | 回显下注金额 |
| `wp` | `transactionModel.winLines`（`WinLinesModel`） | 位置键 JSON 对象；`getWinLinesByPosition(position)` 取值，`winPositions` 为键集合 |
| `lw` | `transactionModel.winValues`（`WinValuesModel`） | 位置键 JSON 对象；`getWinValueByPosition(position)` 取该位置奖金 |
| `rl` | `transactionModel.reels` | 本次滚轴结果 |
| `orl` | `transactionModel.originalReels` | 原始滚轴结果 |

由 bvframework `TransactionModel` 提供、游戏代码只读取的属性：`stateTransitionFrom` / `stateTransitionTo`、`totalWinAmount`、`accumulatedWinAmount`。它们的 JSON 字段名未在游戏模块中定义。

`cwc`、`pcwc` 是响应字段，不是前端提交的投注参数。BetHistory 中的 `tid` 对应本把 `sid`，不是请求 `id`；旺旺旺一把一局，`psid` 也不能代替前驱。只有历史时按 `bt` 串联并核对每次 `blb` 和前一把 `bl`，计数不一致仍判回放失败。排查时用同一请求的 `Spin.request`、`Spin.link`、`Spin` 对齐 `id → sid`，再按 `sid` 找 `bd[].gd`，分清交易与历史之间的差异。不要用样本计数、交易编号或时间戳反推中奖计数。

### 2.3 响应 `dt.si` 游戏字段

`WWWSlotTransactionModel.updateSlotGameTransactionInfo` 读取：

| 字段 | 模型 / 属性 | 说明 |
| --- | --- | --- |
| `bn` | `betNumber` | bet number（`isMultiplierEnabled()` 判断 `bn !== 1`） |
| `mv` | `multiplierValue` | 乘数值 |
| `mp` | `multiplierPosition` | 乘数位置；`WWWResultState` 用它播放乘数停止动画 |
| `pp` | `pushPullAction` | 推拉动作（`slotController.setReelData(fullReels, pushPullReels, pushPullAction)`） |
| `pprl` | `pushPullReels` | 推拉滚轴 |
| `frl` | `fullReels` | 完整滚轴 |
| `ml` | `multiplier` | 乘数（与公共字段 `ml` 同 key） |

`betNumber` 由客户端 UI 选择（`Main.ct` 将选项写入 `transactionModel.betNumber`）；回放历史时取回放数据的 `bn`。

## 3. `GameInfo`

游戏模块本身不拼接 URL，统一调用 bvframework `APIClient.getGameInfo` / `updateGameInfo`；`WWWAPIClient` 继承自它。

| 调用点 | 请求参数 | 说明 |
| --- | --- | --- |
| `Main.xc()`（初始化） | `{ eatk: systemModel.extraAssetTableKey }` | 获取初始 `dt` |
| `Main.sr(wk, cb)`（钱包切换 / `WalletHelper`） | `{ wk }`（`wk` 为空时不传） | 钱包初始化 `WalletHelper.processInitGameInfo` |
| `WWWSpinState` | 无额外业务参数 | Spin 失败时的 `fallbackRequest` |
| `RefreshWorldHandler.Cu` | `{ cs: betSizeValue, ml: betLevelValue }` | 调用 `updateGameInfo` 更新注额选项 |

### 3.1 响应 `dt`

`SlotSystemModel.updateGameInfo(y)` 接收 `dt` 并读取：

| 字段 | 属性 | 说明 |
| --- | --- | --- |
| `cs` | `betSizeList` | 可选下注金额列表 |
| `ml` | `betLevelList` | 可选下注档位列表 |
| `mxl` | `maxLineNumber` | 最大线数 |
| `fbbm` | `featureBuyBetMultiplier` | 购买特色功能倍率 |
| `wt` | `winThresholds`（`WinThresholdsModel`） | 大额中奖阈值 |

`wt`（`WinThresholdsModel`）：

| 字段 | 属性 | 说明 |
| --- | --- | --- |
| `mw` | `mediumWin` | 中奖阈值倍率 |
| `bw` | `bigWin` | Big Win 阈值倍率 |
| `mgw` | `megaWin` | Mega Win 阈值倍率 |
| `smgw` | `superMegaWin` | Super Mega Win 阈值倍率 |

### 3.2 钱包快照 `dt.ls.si`、`dt.inwe`

`WalletHelper.processInitGameInfo` 读取：

| 字段 | 用途 |
| --- | --- |
| `ls.si.wt` | 钱包类型字符串：`"B"`（Bonus）或 `"G"`（Free Game） |
| `ls.si.wbn` | Bonus 钱包：`wbn.s`（状态）、`wbn.bra`、`wbn.ibra` |
| `ls.si.wfg` | Free Game 钱包：`wfg.s`（状态）、`wfg.gc`、`wfg.tg` |
| `inwe` | 钱包提示标志，传给 `footerController.activateWalletNotify(inwe)` |

钱包状态枚举（`WalletHelper` 读 `wfg.s` / `wbn.s`）：

| 名称 | 值 |
| --- | --- |
| `INACTIVE` | 0 |
| `ACTIVE` | 1 |
| `EXPIRED` | 2 |
| `CONVERTED` | 3 |
| `COMPLETED` | 4 |
| `NEW` | 5 |
| `DISCARDED` | 6 |
| `LOCKED` | 7 |

### 3.3 Spin 后的钱包更新

`WalletHelper` 监听 bvframework 的 `Game.TransactionInfoUpdated`，从事件 payload 读取 `wfg` / `wbn`：

| 字段 | 用途 |
| --- | --- |
| `wfg.gc` | 剩余免费游戏数（首尾 `wfg.gc !== wfg.tg` 判断变化） |
| `wfg.tg` | 免费游戏总数 |
| `wfg.s` | 钱包状态（见 §3.2） |
| `wbn.bra` | 剩余奖金金额 |
| `wbn.ibra` | 初始剩余奖金金额（`bra !== ibra` 时提示变化） |
| `wbn.s` | 钱包状态（见 §3.2） |

## 4. 投注历史

与 PG v4 游戏共用 web-api：

- `POST {apiHost}/web-api/game-proxy/v2/BetHistory/Get`
- 表单：`gid / atk / pf / btt / wk / rc / bn / dtf / dtt`
- 响应结构：`dt.bh[]` → `bd[]` → `gd`（每次 spin 的完整数据）

字段口径与分页说明见 [135 协议](../../135-协议.md) 第 5 节。该接口在本游戏的静态包中未定义（由页面外层 web-api 提供），`v2/Spin` 的 `sid` 对应 `bd[].tid`。
