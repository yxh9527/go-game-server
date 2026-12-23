# 60 爱尔兰精灵（Leprechaun Riches） 协议

该游戏是 legacy `/v2/Spin` JSON 客户端：静态 bundle 不含 `Protoutils` / `@api` / `givenName` / `createProtoMessages` 装饰器，没有 protobuf 协议可导出，因此没有 `slots/proto/60.proto`。`generate_proto.mjs` 对该 bundle 报 `Expected one system payload and one transaction response; found 0 and 0`。

本文按 `static/client/slots/60/assets/main/index.0c46a.js` 经 `webcrack@2.16.0` 解混淆后的模块整理。关键模块：`LPCAPIClient`、`LPCSlotTransactionModel`、`LPCDataSource`、`SlotTransactionModel`、`SlotSystemModel`、`WinThresholdsModel`、`LPCSpinState`、`LPCRespinState`、`RefreshWorldHandler`、`WalletHelper`、`Main`。

## 1. 传输与包络

| 项 | 值 |
| --- | --- |
| Spin 端点 | `v2/Spin`（`LPCAPIClient.spin` 调用 `this.requestEngine("v2/Spin", V, cb)`） |
| 请求格式 | `application/x-www-form-urlencoded`；`common.js` 的 `isSpinUrl` 以 `v2/Spin?`（含 `/v2/spin?`）匹配 |
| 响应格式 | `application/json` |
| 成功响应 | 含 `dt` 且 `err == null`（`common.js`：`text.dt && text.err == null`） |
| 鉴权 / 公共参数 | 由 bvframework 的 `requestEngine` 附加；游戏模块只构造下表的业务字段 |

响应中 `dt.si` 是本次 spin 的事务数据，`LPCAPIClient.spin` 直接把它交给 `LPCDataSource.updateTransactionInfo(si)`；`SlotTransactionModel.updateTransactionInfo` 先处理公共字段，再调用 `LPCSlotTransactionModel.updateSlotGameTransactionInfo` 处理游戏字段。

## 2. `v2/Spin`

### 2.1 请求参数

`LPCAPIClient.spin` 构造的对象 `V`：

| 字段 | 值来源 | 说明 |
| --- | --- | --- |
| `cs` | `transactionModel.betSizeValue` | 下注金额 |
| `ml` | `transactionModel.betLevelValue` | 下注档位 |
| `pf` | `Utils.getPlatform()` | 平台 |
| `id` | `transactionModel.transactionId` | 上一把 spin 的 `sid`（链） |
| `crl` | `undefined` | 占位，当前不发送 |
| `wk` | `playerModel.walletKey` | 钱包 key |
| `ets` | `undefined` | 占位，当前不发送 |

### 2.2 响应 `dt.si` 公共字段

`SlotTransactionModel.updateTransactionInfo` 读取，60、24 相同：

| 字段 | 模型属性 | 说明 |
| --- | --- | --- |
| `sid` | 无（`LPCAPIClient.spin` 回调直接读 `dt.si.sid`） | 本把 spin 编号；作为下一把请求的 `id` |
| `ml` | `BetRepository.betLevelValue` | 回显下注档位 |
| `cs` | `BetRepository.betSizeValue` | 回显下注金额 |
| `wp` | `transactionModel.winLines`（`WinLinesModel`） | 位置键 JSON 对象；`getWinLinesByPosition(position)` 取值，`winPositions` 为键集合 |
| `lw` | `transactionModel.winValues`（`WinValuesModel`） | 位置键 JSON 对象；`getWinValueByPosition(position)` 取该位置奖金 |
| `rl` | `transactionModel.reels` | 本次滚轴结果 |
| `orl` | `transactionModel.originalReels` | 原始滚轴结果 |

由 bvframework `TransactionModel` 提供、游戏代码只读取的框架属性：`stateTransitionFrom` / `stateTransitionTo`、`totalWinAmount`、`accumulatedWinAmount`。60 的 `LPCSlotTransactionModel` 导出 `SpinType` 枚举：

| 名称 | 值 |
| --- | --- |
| `NORMAL` | 1 |
| `RESPIN` | 4 |
| `BONUS` | 21 |
| `BONUSRESPIN` | 22 |

状态机按该枚举切换 `LPCNormalGameState` / `LPCBonusGameState`；`stateTransitionFrom` / `stateTransitionTo` 的 JSON 字段名未在游戏模块中定义。

### 2.3 响应 `dt.si` 游戏字段

`LPCSlotTransactionModel.updateSlotGameTransactionInfo` 读取：

| 字段 | 模型 / 属性 | 说明 |
| --- | --- | --- |
| `fs` | `freeSpin`（`FreeSpinModel`） | 免费旋转状态 |
| `eb` | `extendedBlock`（`ExtendedBlockModel`） | 扩展块 |
| `ebb` | `extendedBlockBefore`（`ExtendedBlockModel`） | 扩展块（变更前） |
| `es` | `extendedSymbol`（`ExtendedSymbolModel`） | 扩展符号（原始 JSON） |
| `esb` | `extendedSymbolBefore`（`ExtendedSymbolModel`） | 扩展符号（变更前，原始 JSON） |
| `snww` | `symbolNumberWinWays` | 按客户端 getter 名 |
| `now` | `possibleWinningWays` | 按客户端 getter 名 |
| `bwp` | `blockWinPosition` | 按客户端 getter 名 |
| `ssaw` | `singleSpinAccumulatedWin` | 按客户端 getter 名 |
| `rs` | `respin`（`RespinModel`） | 重转状态 |
| `ptbr` | `positionToBeRemove` | 按客户端 getter 名 |
| `nowpr` | `numberOfWayPerReel` | 按客户端 getter 名 |

`ExtendedSymbolModel` 只保存 `rawData`，不解析子字段（`LPCRespinState` 通过 `extendedSymbolBefore.rawData` 原样使用）。

#### `fs`（`FreeSpinModel`）

| 字段 | 属性 | 说明 |
| --- | --- | --- |
| `s` | `freeSpinRemaining` | 剩余免费旋转数 |
| `ts` | `totalFreeSpin` | 免费旋转总数 |
| `m` | `multiplier` | 倍率状态 |
| `lwa` | `lineWinAmount` | 线中奖额 |
| `aw` | `freeSpinAccumulatedWin` | 免费旋转累计中奖 |
| `nm` | `nextMultiplier` | 下一倍率 |
| `nosa` | `numberOfStepAdded` | 增加的步数 |

#### `rs`（`RespinModel`）

| 字段 | 属性 | 说明 |
| --- | --- | --- |
| `bweb` | `brokenWildExtendedBlock`（`ExtendedBlockModel`） | 破裂 wild 扩展块 |
| `esst` | `extendedSymbolSymbolTransformation` | 扩展符号变换 |
| `espt` | `extendedSymbolPositionTransformation` | 扩展位置变换 |
| `rns` | `reelNextSymbol` | 下一组滚轴；缺失或空值时客户端抛 `next reel is undefined` |

#### `eb` / `ebb` / `rs.bweb`（`ExtendedBlockModel`）

| 字段 | 属性 | 说明 |
| --- | --- | --- |
| `fp` | `firstPosition` | 起始位置 |
| `bt` | `blockType` | 块类型 |
| `ls` | `lifeSpan` | 生命周期 |
| `lp` | `lastPosition` | 结束位置 |

### 2.4 Spin 后的钱包更新

`WalletHelper` 监听 bvframework 的 `Game.TransactionInfoUpdated`，从事件 payload 读取 `wfg`（免费游戏钱包）与 `wbn`（奖金钱包）：

| 字段 | 用途 |
| --- | --- |
| `wfg.gc` | 剩余免费游戏数（取首尾 `wfg.gc !== wfg.tg` 判断是否有变化） |
| `wfg.tg` | 免费游戏总数 |
| `wfg.s` | 钱包状态（枚举见 §3.2） |
| `wbn.bra` | 剩余奖金金额 |
| `wbn.ibra` | 初始剩余奖金金额（`bra !== ibra` 时提示变化） |
| `wbn.s` | 钱包状态（枚举见 §3.2） |

## 3. `GameInfo`

游戏模块本身不拼接 URL，统一调用 bvframework `APIClient.getGameInfo` / `updateGameInfo`；`LPCAPIClient` 继承自它。

| 调用点 | 请求参数 | 说明 |
| --- | --- | --- |
| `Main.cf()`（初始化） | `{ eatk: systemModel.extraAssetTableKey }` | 获取初始 `dt` |
| `Main.xf(wk, cb)`（钱包切换 / `WalletHelper`） | `{ wk }`（`wk` 为空时不传） | 钱包初始化 `WalletHelper.processInitGameInfo` |
| `LPCSpinState` / `LPCRespinState` | 无额外业务参数 | Spin 失败时的 `fallbackRequest` |
| `RefreshWorldHandler.Jv` | `{ cs: betSizeValue, ml: betLevelValue }` | 调用 `updateGameInfo` 更新注额选项 |

### 3.1 响应 `dt`

`LPCDataSource.updateGameInfo(W)` 使用完整响应 `W`（读取 `W.dt.wt`），`SlotSystemModel.updateGameInfo(y)` 接收 `dt` 并读取：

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

## 4. 投注历史

与 PG v4 游戏共用 web-api：

- `POST {apiHost}/web-api/game-proxy/v2/BetHistory/Get`
- 表单：`gid / atk / pf / btt / wk / rc / bn / dtf / dtt`
- 响应结构：`dt.bh[]` → `bd[]` → `gd`（每次 spin 的完整数据）

字段口径与分页说明见 [135 协议](../../135-协议.md) 第 5 节。该接口在本游戏的静态包中未定义（由页面外层 web-api 提供），`v2/Spin` 的 `sid` 对应 `bd[].tid`。
