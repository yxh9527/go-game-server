# Slots 卡死问题交接：爱尔兰精灵（60）与 PG Shell

更新：2026-12-29。A/B/C/D 现场来自本地 `leprechaun-riches`（60）、v2 JSON、当前导出客户端；公共防护脚本已统一注入全部 26 款电子游戏入口（2026-12-29 逐款验证首次进入），并新增试玩模式 `Alert.Show` 事件级拦截与 `Game.StopAutoplay` 拦截（中英文及 1000 局挂机验证）。接入和资金规则见 [slots 说明](../slots/docs/slots.md)。

## 先看结论

**先分清事务没推进，还是已回闲但输入没送达。** A、B 两种启动截留，C 已扣款后不续转，以及 D 已回闲但输入失效，直接原因均是客户端内嵌的 `@mobiledev/opus` 反调试毒药；2026-12-29 起由 `static/client/slots/common/slots-poison-guard.js` 在游戏入口渲染时去注释内联，为全部电子游戏注入 `slots-poison-guard` 中和，见下一节。服务端重进提前结清、上局与钱包字段混用等修复继续保留。这里的 Shell 指游戏内部 PG 公共框架，不是大厅、iframe 或 `cache/client-web/slots.ts` 的开发壳脚本。

| 现场 | 最早能区分正常与异常的证据 | 最后卡点 | 是否已扣款 |
| --- | --- | --- | --- |
| A：界面出现，无法开始交易 | 已采到的 `Shell.EnableSleep` 回调为 `false`、`error=false`，随后 `Game.ViewPopulated`；早于登录请求 | `setup → idle`，`Game.TransactionStateComplete` 被 Shell 截留 | 否，`sid=0`，尚无 Spin |
| B：同样停在启动界面 | `Shell.EnableSleep=true`；另有 `Game.ViewSuccess`，没有 `ViewPopulated`。正常样本也可能发 `ViewSuccess`，不能仅凭此判断 | `setup → idle`，`Game.TransactionStateTransition` 被 Shell 截留 | 否，`sid=0`，尚无 Spin |
| C：普通中奖后未续转 | 首笔 Spin 成功，`st=1,nst=4`，特效回调已完成 | `idle → action`，钱包已放行，Shell 截留 `Game.TransactionStateTransition`，没有下一笔请求 | **是，勿重发首把** |
| D：已经 `idle` 但输入失效 | `Game.TransactionStateChanged(idle)`、`Game.InUIIdleState` 都已到达；独立节点能注册监听，`emit` 能送达 | `Node.dispatchEvent` 返回 `false`，目标未赋值，`once` 和 `on` 都没收到 | 该样本未发 Spin |

**A/B/C 先看事务持有者，D 先看节点派发。** 四者的直接机制已定位为同一客户端反调试组件，根因与修复见下一节；历史现场仍可用于核对事件次序。不要以增加刷新、提示、超时，或移除监听器、强制放行、伪造返回值代替修复。

## 根因与修复：客户端 opus 毒药（2026-12-28 晚）

A/B/C/D 的共同直接原因：导出的 PG 客户端在多个 bundle（wallet、paytable-rules、slot-menu、事务状态机等）中打包了 `@mobiledev/opus`。它监听正常业务会发出的 View 事件，在 0~5 秒随机延迟（`setTimeout`）后执行破坏：

| 触发事件 | 延迟后的副作用 | 对应现象 |
| --- | --- | --- |
| `Game.ViewPopulated` | `shell.context.event.on("Game.TransactionStateComplete", e => e.intercept())` | A：`setup → idle` 的 `Complete` 被截留 |
| `Game.ViewSuccess` | `shell.context.event.on("Game.TransactionStateTransition", e => e.intercept())` | B/C：下一次 `Transition`（含 `idle → action` 续转）被截留 |
| `Game.ViewWarning` | `cc.Node.prototype.dispatchEvent = () => false` | D：`dispatchEvent` 返回 `false`、`event.target` 未赋值 |
| `Game.ViewLoading` | `cc.Node.prototype.setScale = function(){ this.destroy && this.destroy() }` | 节点被销毁 |
| `Game.ViewError` | `cc.renderer.render = function(){}` | 画面停止渲染；`verifyHost` 5% 概率校验失败经 `poisoning(1)` 也发此事件 |

另有 `preset-4`：`Wallet.InitWallet` 失败后由 `legacyPoisoning()` 向 `window.opusAudio` 发随机事件，延迟 2~5 秒后覆盖 `cc.Spawn/Sequence._actionOneTwo`、`cc.Scheduler.prototype.update`、`cc.Animation.prototype.play`、`cc.Node.prototype.dispatchEvent`，调用 `cc.view.setFrameSize(0, 0)`，并在当前构建中把 `cc.ActionInterval.prototype.startWithTarget` 置为 `undefined`。`verify/api` 的 `emitApiEvent` 在 `Game.RequestGameName` 响应非 `true` 时会跳过回调，阻断 `Transition.propagate()`。

触发源都是正常事件：`Shell.EnableSleep=false` 分支会发 `ViewPopulated`，paytable-rules 会发 `ViewSuccess`，slot-menu 等会发 `ViewWarning`/`ViewError`/`ViewLoading`。毒药延迟与启动或续转竞争，表现为首次进入随机卡在 `setup`、连消后不续转、已回闲但输入失效。毒药注册都发生在 `setTimeout` 回调中，调用栈只有一个 `blob:` 帧，与模块加载期的正常订阅不同。

**修复**：公共脚本 `static/client/slots/common/slots-poison-guard.js`（带注释的源文件，各游戏 `index.html` 保持原样）由渲染层去注释后内联到所有游戏入口：

- `shared/slot-poison-guard.ts`：`stripJsComments` 去掉 `//`、`/* */` 注释（保留字符串、模板、正则和 ASI 换行），`injectSlotPoisonGuard` 把去注释后的脚本包成 `<script id="slots-poison-guard">` 放到 `<head>` 开头，早于任何游戏脚本；按公共 JS 的 `mtime:size` 缓存。
- `shared/slot-entry.ts` 的 `injectSlotEntry` 与 `shared/hall-assets.ts` 的 `mountHallAssets` 在 `/<id>/index.html`、`/slots/<id>/index.html` 渲染时注入生产也需要的 `<script id="slots-api-origin">` 与 `slots-poison-guard`。API 入口由 `public.slots_api_url` 配置（任意 http(s) origin，缺省为页面同源），入口脚本写入 `window.__GOGAME_SLOTS_API_ORIGIN__` 并把所有 `/web-api/`、`/game-api/` 请求统一改到该入口；不再按当前 host 推导或生成 `api.` 子域名。`cache/client-web/slots.ts` 只在开发环境由 hall 动态加载：保留本地参数重定向、GO loader/品牌补丁、`slots-spin-observer` 与启动诊断，生产 HTML 不含这些开发注入。`npm run build:prod` / `build:prodJs` 编译 `shared/` 并复制 `static/`，生产不依赖 `cache/`；`cache/slots/` 仅保留 dev 钱包/模拟壳，按 `cache/README.md` 不进入生产包。
- 公共脚本逻辑：
  - 包装 `window.shell.context.event.on/once`，丢弃调用栈仅 1 个 `blob:` 帧的 `Game.TransactionStateComplete`/`Game.TransactionStateTransition` 注册；
  - 包装 `emit`，让 `Game.RequestGameName` 完成回调强制 `event.response = true`；
  - 接管 `window.opusAudio`，丢弃 `preset-4` 的监听注册，使 `legacyPoisoning()` 的 `opusAudio.emit` 无监听者；
  - 页面加载阶段每 5ms 检查并锁定 `cc.Node.prototype.dispatchEvent/setScale`、`cc.renderer.render`、`cc.Scheduler.prototype.update`、`cc.Spawn/Sequence._actionOneTwo`、`cc.view.setFrameSize`（忽略 `(0,0)`）、`cc.Animation.prototype.play`、`cc.ActionInterval.prototype.startWithTarget`、`shell.WebAudio.prototype.play`；`shell.context.event` 与上述 Cocos 目标就绪并锁定后（实测约 1.2 秒）清除定时器，不再常驻；仅在个别目标无法用 `Object.defineProperty` 锁定时才保留 100ms 恢复轮询；
  - 不修改 `Math.random`/`parseInt`/`setTimeout`/`Date`/`Date.now`，不触发 `checkNativeComponents`，不跳过校验，不改协议、钱包或交易状态机。

**验证**（本机有头 Chrome，独立 MemoryStore 槽位服务，未读写共享 Redis）：

| 验证 | 结果 | 现场 |
| --- | --- | --- |
| 全新上下文首次进入 20 轮 | 20/20 原生 `setup → idle`，无 `[slots]` 告警和页面异常。第 13/15/19 轮命中 `EnableSleep=false` → `Game.ViewPopulated`，第 2/5 轮 `ViewWarning`，第 2 轮 `ViewSuccess`，第 3 轮 `ViewError`，均正常 | `tmpTest/final-1798466579825/` |
| 同上下文刷新 4 轮 | 4/4 进入 `idle` | `tmpTest/final-1798466703636/` |
| 强制 emit 5 个 `Game.View*` | 毒药写入被丢弃或忽略（`blocked:tx`、`guarded:dispatchEvent/setScale/render`），状态机保持 `idle` | `tmpTest/final-1798465941901/` |
| 强制 emit `opusAudio` 的 `enable/start/pause/stop` | 覆盖被忽略，无页面异常 | `tmpTest/final-1798465865782/` |
| 连续 Spin 2 轮 × 12 把 | 24/24 成功；多轮 `st=4` 连消（最长自动续转 10 把）自动回到 `nst=1` 与 `idle` | `tmpTest/final-1798466817504/` |
| 全部 26 款游戏首次进入（2026-12-29，渲染注入） | 26/26 点击开始后进入 `idle`；渲染 HTML 26/26 含 `slots-poison-guard` 且无注释；`__slotsPoisonGuard`/`__slotsPoisonGuardDone` 为 true，无 `[slots]` 告警/页面异常 | `tmpTest/all-games-1798514915755/` |
| 全部 26 款游戏多轮首次进入（5 轮/款） | 130/130 进入 `idle`，0 失败；单次就绪 2.7~4.5 秒 | `tmpTest/all-games-repeat-1798515502261/` |
| 全部 26 款游戏延迟窗口复测（3 轮/款，进入后静置 5.5 秒覆盖 0~5 秒毒药延迟） | 78/78 保持 `idle`，0 失败 | `tmpTest/all-games-repeat-1798516420701/` |
| 全部 26 款强制触发毒药事件（5 个 `Game.View*` + `opusAudio` 4 事件，静置 6.5 秒） | 26/26 状态保持 `idle`、10 个目标方法引用未变、无异常；每款 `shell.context.event` 与 `opusAudio` 都存在 | `tmpTest/all-games-force-1798516112128/` |
| 官方 `check-slots.ts` 全部 26 款（渲染注入后，分 4 批） | 56 次进入、56 次开始、172 次点击、268 笔 Spin、56 次 GameInfo；26/26 达标，`errors=[]`、`recoveries=[]`、`preserved=false`；60 历史 57/57、24 历史 6/6，均无 `missing`/`pending` | `tmpTest/check-slots-20261229/summary.jsonl` |
| 生产构建产物验证（2026-12-29） | `npm run build:prodJs` / `npm run build:prod` 均成功；经 `shared/cjs-runtime.js` 加载编译产物 `shared/hall-assets.js`，`/60/index.html`、`/slots/60/index.html`、`/48/index.html` 均内联去注释 guard；hall release 模块含 `shared/slot-poison-guard.js`（JSC 包含 `.jsc`），`static/client/slots/60/index.html` 本身不含内联 guard | `dist/production/` |
| 入口注入归属（2026-12-29） | 共享 `shared/slot-entry.ts` 只保留生产需要的 API 入口改写与防毒脚本；`mountHallAssets` 生产 HTML 含 `slots-poison-guard`、`slots-api-origin`，不含 `go_brand_loader`/`go_brand_patch`/`slots-spin-observer`/`slot-reentry`。开发壳 `cache/client-web/slots.ts` 保留本地参数重定向、loader/品牌补丁与启动检查，仅 dev 加载；`build:prod` hall release 含 `shared/slot-entry.jsc` 且生产包无 `cache/`；`check-slots.ts` 60 与 48 均通过 | `test/slots/slot-poison-guard.test.ts`、`dist/production/` |
| API 入口可配置（2026-12-29） | `public.slots_api_url` 可配置任意 http(s) origin（`browserEndpoints` 校验并规范化），缺省使用页面同源；入口脚本与静态 `multi-dock.js` 都读取 `window.__GOGAME_SLOTS_API_ORIGIN__`，代码和渲染 HTML 不再生成/推导 `api.` 子域名；入口脚本按 `/web-api/`、`/game-api/` 路径字符串改写（不用 `new URL()` 解析，避免 `api.0.0.1` 这类 Chrome 非法主机名回落到原地址）；`/web-api/`、`/game-api/` 以外的路径不被改写。最终代码 `check-slots.ts 48`（2 次进入、6 笔 Spin）与 `60`（6 次进入、39 笔 Spin、历史 39/39）通过 | `test/slots/slot-poison-guard.test.ts`、`test/hall/single-host.test.ts`、`tmpTest` 现场 |

另一次 25 把连续 Spin 在第 24 把弹出客户端“您正处于试玩模式”提示（旧现象，不是卡死，见 `tmpTest/final-1798466138273/`）。该提示已确认为 **DOM 弹窗**，触发源是 `Alert.Show` 事件；2026-12-29 已改为公共入口的事件级拦截，并同步丢弃 demo 回调发出的 `Game.StopAutoplay`，避免 1000 局挂机被中断，见下一节。以上是本地开发入口与开发钱包，未验证正式接入。

## 试玩模式 DOM 弹窗（General.DemoMessage，2026-12-29）

### 现象与结论

60 等游戏在试玩/开发钱包下连续 Spin 一段时间后会弹出“您正处于试玩模式”对话框（英文 `You are playing in Demo Mode!`），对话框遮挡画面并阻断 `setup → idle`，点击“继续/Continue”才恢复。**它不是 Cocos 弹窗，是 `#game-overlay` 下的 DOM。**

弹窗出现时实测（页面保留后检查，尚未关闭）：

- DOM 路径：`#game-overlay > .alert_holder > .screen_center > .slot_alert.slot_alert_show > .message.message_padding.single_content_padding > b`；同层有 `.ui_block` 遮罩（`z-index:1000`）。
- DOM 片段：`<div class="message ..."><b>您正处于试玩模式</b></div>`；按钮为 `.btn_content.btn_content_row > .button.row > .text`，按钮文字分别是“继续”和“退出”；英文分别是 `Continue` 和 `Quit`。
- Cocos 侧对照：`cc.director.getScene()` 中 `DialogController.ue === false`，场景 `cc.Label`/`cc.RichText` 没有任何试玩提示文案；因此不能去改 `DialogController` 或 Cocos 节点。
- 调试命令示例（在游戏 frame 内）：
  ```js
  [...document.querySelectorAll('#game-overlay .alert_holder')].map(h => ({
    text: h.querySelector('.message')?.textContent,
    html: h.outerHTML.slice(0, 500),
  }))
  ```

### 触发逻辑（可复用证据）

公共 bundle `static/client/slots/shared/e02b9bf0d2/51353bae0e.bac06.js` 同时被 60 等游戏加载；用 `webcrack@2.16.0` 去混淆（`npx -y webcrack@2.16.0 <file> -o <dir>`，缓存目录需可写，例如 `npm_config_cache=/tmp/pg-slot-proto-npm-cache`）后可读到：

- `U83[776]` 是试玩计数；`m9O()` 初始化为 `U83[799] > 0 ? U83[799] : 20 + Math.floor(Math.random() * 21)`，即随机 20~40 次。
- Spin 流程回调里执行 `U83[776] -= 1`；到 0 时 `m0a()` 组装操作按钮（“继续/Continue”为第一按钮），并调用 `N6({ title_message, content_message: U83[635], actions })`。
- `U83[635]` 取当前语言 `General.DemoMessage`；按钮文案来自 `General.DemoContinue`（继续/Continue）和退出项。`N6` 通过事件总线 `x2()`（`U83[56]`）通知 UI 层渲染 DOM 对话框，因此它走 DOM/UI 层，不经过 Cocos `DialogController`。
- 在调用 `N6(...)` 发 `Alert.Show` 之前，`m0a()` 还会先调用传入的 `onDemoCountReachedCallback`（函数 `K3D`），通过 `x2().emit("Game.StopAutoplay")` 发出停止事件；shell 的 `emitAutoplayStartedEvent` 用 `context.once("Game.StopAutoplay", ...)` 把游戏切出 auto spin。因此只拦截 `Alert.Show` 虽然不显示弹窗，1000 局挂机仍会被中断。
- 本地化值：`static/client/slots/shared/984721902a/c9dcf4293f.86846.json`（zh：`您正处于试玩模式` / `继续` / `退出`）；`7bc6ed27dc.d0275.json`（en：`You are playing in Demo Mode!` / `Continue` / `Quit`）。多语言均由 `shell.I18n` 按 `General.DemoMessage` 生成。
- 复现：60 连续 Spin 直到随机计数到 0（实测 24、39、26 把等不同次数），弹窗即出现；点击第一按钮后 `setup → idle`。命中后**不要立即关闭页面/context**，否则只剩截图，无法判断 DOM 或 Cocos；应保留页面再读取 `.alert_holder` DOM、`getComputedStyle` 和 `cc.director.getScene()`。现场截图与摘要保存在 `tmpTest/demo-dialog-20261229/`（`popup.png`、`dm2-run.log`、`summary.json`）。

### 修复

在公共脚本 `static/client/slots/common/slots-poison-guard.js` 的 `guardGameContext()` 中做事件级拦截，由现有入口渲染链路同时注入 dev/prod（不需要改 `cache/`、bundle、Cocos、协议或服务端）：

- `x2()` 返回 `shell.getGameContext()`；`N6()` 通过该对象的 `emit("Alert.Show", payload, done)` 请求 UI 渲染弹窗（实测 `payload` 为 `{title, content, actions:[{label, handler:0}, ...]}`，`done` 为回调）；定时器中用 `guardGameContext()` 在 `getGameContext().emit` 出现后包装并记住原始 `emit`；
- 命中条件：`type === "Alert.Show"`、`typeof done === "function"`、`payload.content` 规范化后等于当前语言 `window.shell.I18n.t("General.DemoMessage")` 或 `I18n.phrases["General.DemoMessage"]`，另保留 zh/en 文案子串回退（Unicode 转义避免源码嵌中文）；
- 命中时不转发事件，UI 不会创建任何 `.alert_holder` DOM；异步调用 `done({ response: 0 })`。`N6` 的回调读取 `arguments[0][0].response` 作为 `actions` 索引并执行对应 handler，索引 0 正是第一按钮（继续/Continue），会执行原 `finalCallback(true) + I0J()`；设置 `window.__slotsDemoGuardDismissed` 计数供验证；
- 同一包装器对 `type === "Game.StopAutoplay"` 延迟到微任务转发：两套共享页面框架（24/60 的 `e02b9bf0d2/51353bae0e.bac06.js` 与其余 24 款的 `b4d9192613/321ac46ae6.93302.js`）在试玩计数归零时都会在同一同步调用链里先 emit `Game.StopAutoplay`、再 emit 试玩 `Alert.Show`；若同一链随后命中试玩 `Alert.Show`，取消待转发的停止事件并累加 `window.__slotsDemoStopAutoplaySuppressed`，否则微任务照常转发手动停止或其他来源的 `Game.StopAutoplay`。不再依赖 `K3D`/`m0a` 等混淆函数名，两套框架都覆盖；
- 其他事件和普通 `Alert.Show` 弹窗仍原样转发；旧 DOM `MutationObserver` + 模拟点击逻辑已删除；
- 轮询定时器在事件锁定、`guardGameContext()` 成功且全部 Cocos 目标就绪后 `clearInterval`，不再常驻（`window.__slotsPoisonGuardDone = true`）。

### 为什么不直接修改 bundle / webcrack 回编（2026-12-29 实验）

原文件 MD5：`57f58016196a7c9c11cba562708a07c9`。尝试在 `51353bae0e.bac06.js` 的 `m0a()` 中直接去掉 `N6({...})` 弹窗调用，结果均无法启动：

| 变体 | 60 进入结果 |
| --- | --- |
| 原文件 | 正常加载，出现开始按钮 |
| `m0a()` 末尾 `N6({...})` → `T1g[4][0].handler();`（模拟“继续”回调） | 卡在 `加载资源失败，系统正在重试...（第4次）[0%]`，无开始按钮；恢复原文件后立即正常 |
| `m0a()` 末尾 `N6({...})` → `0;`（只去掉弹窗，不改其他逻辑） | 同样卡在 `加载资源失败...（第3次）[0%]`，无开始按钮 |
| `m0a()` 函数体开头插入一个无害分号 `;` | 仍卡在 `加载资源失败...（第3次）[0%]`，无开始按钮 |
| 外层 IIFE 内（`(function(){` 后）插入一个无害分号 `;` | 仍卡在 `加载资源失败...（第3次）[0%]`，无开始按钮 |
| 文件末尾（IIFE 外）追加空格、分号或 `/*x*/` 注释 | 均正常加载，出现开始按钮 |

说明拦截不是整文件哈希：如果整文件哈希校验，文件末尾追加空格/分号/注释也会失败；但外层 IIFE 内部任何改动（甚至无害分号）都会触发完整性/反篡改校验，阻止资源加载。`webcrack` 去混淆再回编会重排/重命名/改写大量函数文本，同样过不了该检查（除非继续定位并绕过完整性校验本身）。可行的“文件级”修改只能放在外层 IIFE 之外（例如追加代码挂钩公共边界），但这样仍需依赖运行时 API，且会被重新导出覆盖；入口注入保持 `51353bae0e.bac06.js` 原字节不变，并已通过 `getGameContext().emit` 在事件层解决。现场实验记录：`tmpTest/demo-dialog-patch-experiment-20261229.md`。

验证结果（2026-12-29）：

| 验证 | 结果 |
| --- | --- |
| 现场 DOM/Cocos 判定 | `.alert_holder` / `.message > b` 在 DOM 中可见；`DialogController.ue=false`，Cocos Label 无匹配 |
| `N6` 事件与回调实测（CDP 断点调用） | `Alert.Show` payload `{title:"试玩提醒", content:"您正处于试玩模式", actions:[{label:"继续",handler:0},{label:"退出",handler:1}]}`，`done` 为函数；调用 `done({response:0})` 后第一 handler 执行、`clicked="continue"`、`dom=0` |
| 真实浏览器中文版（60，CDP 强制 `U83[776]=1` 后 1 次 Spin） | `dismissed=1`、`alert=0`、`phase=idle`、`guardDone=true`、`demoDom=[]`；未创建试玩 DOM |
| 真实浏览器英文版（60，`l=en`，同样强制 1 次 Spin） | `dismissed=1`、`alert=0`、`phase=idle`、`guardDone=true`、`demoDom=[]`；未创建试玩 DOM |
| 1000 局挂机 + 强制 demo（60，自动旋转面板选 `1000`） | CDP 在 `A1D` 将 `U83[776]=0` 后 1 次 Spin 触发 demo：`dismissed=1`、`suppressed=1`、`alert=0`；自动旋转继续从第 1 把跑到第 3 把；随后手动 `emit("Game.StopAutoplay")` 仍触发 `Game.AutoplayStateChanged Stop` |
| 1000 局挂机 + 自然 demo（60，不强制计数，直接 URL 刷新后测试） | 第 33 把自然触发：`dismissed=1`、`suppressed=1`、`alert=0`、`demoDom=[]`；自动旋转继续到第 35 把；手动 `Game.StopAutoplay` 仍触发 `Game.AutoplayStateChanged Stop` |
| 源码/脚本回归 | `slots-poison-guard` 去注释后仍可执行并包含 `guardGameContext`/`Alert.Show`/`General.DemoMessage`；`test/slots/slot-poison-guard.test.ts` 等 73 项相关回归通过（含同链取消/手动停止行为测试） |
| 两套共享框架真实回归（2026-12-30） | 24/60 使用 `e02b9bf0d2/51353bae0e.bac06.js`，其余 24 款使用 `b4d9192613/321ac46ae6.93302.js`。60 强制第 2 把触发 demo：`dismissed=1`、`suppressed=1`、`alert=0`，自动旋转继续到第 4 把；手动 `emit("Game.StopAutoplay")` 仍触发 `Game.AutoplayStateChanged Stop`。旧框架 48 自动旋转选 `1000`，第 26 把自然触发：`dismissed=1`、`suppressed=1`、`alert=false`，继续到第 28 把；手动 `emit("Game.StopAutoplay")` 监听 `immediate=0 → after=1` |
| 生产产物验证 | `npm run build:prodJs` 后 `dist/production/static/client/slots/common/slots-poison-guard.js` 含 `guardGameContext`/`Alert.Show`/`General.DemoMessage`；渲染 `/60/index.html` 含 `slots-poison-guard`、`slots-api-origin`，不含开发脚本 |
| 直接改 bundle 实验（2026-12-29） | 原文件可加载；外层 IIFE 内改 `m0a` 或插入无害分号均报 `加载资源失败... [0%]`；仅文件末尾（IIFE 外）追加空格/分号/注释仍可加载；已恢复原文件 MD5 `57f58016196a7c9c11cba562708a07c9` |

轮询定时器改为初始化后停止的复验（`tmpTest/lockstop-*`，页面均返回 `__slotsPoisonGuardDone=true`）：12 轮全新上下文首次进入 12/12 进入 `idle`；4 轮同上下文刷新 4/4；强制 emit 5 个 `Game.View*` 与 `opusAudio` 四事件 2 轮均无属性变化、无页面异常且保持 `idle`（其中一轮命中 `EnableSleep=false` → `ViewPopulated`）；连续 Spin 2 轮 × 12 把 24/24 成功（多次 `st=4` 连消自动回 `nst=1`）；`TMPDIR=/tmp node --import tsx test/browser/check-slots.ts 60` 随后复跑为 6 次进入、18 次点击、44 笔 Spin（含自动续转）、历史 44/44 一致，无错误。公共脚本抽离与渲染注入后，`TMPDIR=/tmp node --import tsx test/browser/check-slots.ts 60 104` 再次通过：60 六次进入、18 次点击、57 笔 Spin，历史 57/57 一致；104 两次进入、6 次点击、8 笔 Spin；均无错误与恢复提示（`recoveries=[]`、`preserved=false`）。

## 最有用的现场

路径相对仓库根目录。`tmpTest/` 和 `logs/` 均被 Git 忽略，换工作区需要单独传递脱敏证据。下表的行号从 1 开始；时间取 JSONL 顶层 `ms`（采集器相对时间），不要与 `data[0]` 的页面时钟混算。每个目录的 `server.jsonl` 是服务端记录，按 `requestId` 与浏览器 `response` 对齐。`N.jpg` 是同编号现场截图，**不能仅凭画面判断是否已进入 `idle`**。

| 场景 | 先打开的文件 | 关键行 |
| --- | --- | --- |
| A 卡住 | `tmpTest/irish-source-1798450037841/1.jsonl` | 125 回调 `false`；129 `ViewPopulated`；193 才发登录；507、549、580 注册 `Complete`；603 派发；619 截留；620 仍为 `setup` |
| A 正常对照 | `tmpTest/irish-source-1798450037841/2.jsonl` | 114 回调 `true`；576 完成事件；605 `InUIIdleState`；619 为 `idle` |
| B 卡住 | `tmpTest/irish-source-1798449793408/1.jsonl` | 136 回调 `true`；563–564 `RequestGameName → ViewSuccess`；569 注册；581 派发；585 再注册；586 截留；587 仍为 `setup` |
| B 正常对照 | `tmpTest/irish-source-1798449793408/2.jsonl` | 125 回调 `true`；568–569 `Transition → Complete`；574 `InUIIdleState`；578 为 `idle` |
| A 的定时器父事件 | `tmpTest/irish-compare-1798449074522/1.jsonl` | 10 `ViewPopulated`；16 登录；37、55、89 注册；88 已派发 `Complete`；90 截留；92 `scheduling` 记录三个定时器的父事件 |
| 最小开发入口 | `tmpTest/irish-entry-1798450789589/5.jsonl` | 381 挂载记录器；385 `from=setup,to=idle,held=false`。同目录 `1.jsonl`、`3.jsonl` 为相同入口的正常对照 |
| D 输入失效 | `tmpTest/irish-delivery-1798462174630/6.jsonl` | 73 输入告警；79、100、101 三次独立节点测试；99 已 `idle`；104 `delivery=[0,0,1,1]` |
| D 正常对照 | `tmpTest/irish-delivery-1798462174630/1.jsonl` | 437、460、461 三次测试；464 `delivery=[1,1,1,1]` |
| A 反向对照 | `tmpTest/irish-dispatch-1798462496614/8.jsonl` | 50 `EnableSleep=false`；92 `Complete` 截留；94、97 仍是四种事件全送达 |

### 同一页面刷新：完整响应体相同，执行结果仍然不同

`tmpTest/irish-origin-1798459730321/` 来自一个有头 Chrome 的同一上下文，均未发 Spin。第一次为基线，后续每次刷新按接口路径在内存中将浏览器 `response.body()` 与基线 `Buffer.equals` 对比，只记录 `sameBytesAsFirst`，不落盘认证原文。这是浏览器解码后的响应体比较，不包括 HTTP 头、时序、浏览器内存和全部请求凭证。不同于早期的脱敏 JSON 对比。

| 记录 | 分歧 | 结局 |
| --- | --- | --- |
| `1.jsonl` | 79 `EnableSleep=true`，445 发 `Complete(idle)` | 447 `Changed(idle)`，451 `InUIIdleState` |
| `2.jsonl` | 72 菜单发 `RequestGameName`，73 规则组件发 `ViewSuccess`，78 菜单回调 `true` | 90 已 `Changed(idle)`，94 `InUIIdleState` |
| `4.jsonl` | 49 `EnableSleep=false`，50 `ViewPopulated`，52 才发登录。69、77、78 的钱包初始化、钱包处理、菜单判断均 `true` | 88 发 `Complete(idle)`，89 确认 Shell 仍持有，没有 `Changed(idle)` |
| `7.jsonl` | 73 输入探针失败，发生在点击开始之前 | 采集器未点开始，不能归入事务卡死 |

以上三次刷新各自四个 `sameBytesAsFirst` 全为 `true`，包括 `verifySession`。第 4 次分歧比登录请求早 108 ms。这排除了**这些响应体内容不同**作为本组差异的解释，并未证明授权环境、执行先后或其他输入都相同。第 7 次与另一个独立菜单验证 `tmpTest/irish-input-1798455232204/6.jsonl` 不要混为一场：后者已回闲，进入前后探针均失败，点击菜单后未展开；正常对照见同目录 `1-menu.jpg`。

### A：登录前已发生分歧

同一条故障记录中，1558 ms 收到 `Shell.EnableSleep=false`，1560 ms 发出 `Game.ViewPopulated`，1742 ms 才发 `verifySession`，1787 ms 发 `GameInfo`。第一条事务监听器在 2815 ms 注册，4600 ms 才挂载 autospin。4677 ms 发 `Transition`，4680 ms 发 `Complete`，6182 ms 记录 `shell transition pending`。

另一组 Chrome 性能时间线确认，三个监听器对应的计时器是在 `Game.ViewPopulated` 处理期间创建的。第三次注册晚于此次 `Complete` 派发，不能将其视为首次中断的原因。**计时器创建、监听器注册、事件派发、确认仍未放行是四个不同时间点。**

**直接判断和上游输入要分开。** `tmpTest/irish-source-1798450037841/1.jsonl` 与 `2.jsonl` 中 `Shell.EnableSleep` 返回事件总线的异步栈相同。两次都走正常返回分支，`error=false`，未走把异常写入事件的分支。完成处理器检查“返回值为假或事件带错误”。本次卡住命中前一项，随后派发 `ViewPopulated`；正常返回 `true` 时继续启动。这说明布尔否定发生在进入事务状态机之前，不是 `T_b` 主动拒绝 `idle`，也不是异常处理器吞掉了 JS 异常。

**待证假设：** 不同组件的环境检查与启动时序共同决定是否有监听器在此次事件派发时持有它。单独的固定域名、过期或 HTTP 回包差异不能解释同一页面有时正常、有时卡住。对照代码里明文 `domain` 字段与 `category/code/error` 同属错误对象，不是主机名证据。钱包的 `Wallet.InitWallet`、`Wallet.ProcessWallet` 与 Shell 的 `EnableSleep` 不是同一个返回值；第 4 次前两者都为 `true`，不能把 Shell 的 `false` 归为钱包主机或有效期检查失败。

### B：`EnableSleep=true` 也能卡住

同一条记录中，4434 ms 发资源请求，4439 ms 先后出现 `Game.RequestGameName`、`Game.ViewSuccess`，4449 ms 才收到资源响应。4545 ms 有首个 `Transition` 监听注册，4596 ms 挂载 autospin，4669 ms 发启动 `Transition`，6171 ms 仍被截留。不能用稍后返回的空资源列表解释此前已经出现的 `ViewSuccess`。这一场未记录到足以判定具体失败原因的内部错误码。**`Game.RequestGameName` 是内部事件，不等同于 HTTP `GameName/Get`。**

**更正调用方归属。** `Game.RequestGameNames`（复数）是读取名字，`Game.RequestGameName`（单数）有多个调用方。在 `irish-source-*` 的 20 组栈中，第一次单数事件来自 `slot-menu.js`（501439 字节，`R3`）；正常组在 `Changed(idle)` 后、目标为 `action` 时，钱包 `wallet.js`（422103 字节）才发第二次。卡住组未进入 `action`，所以没有第二次调用，不能倒推为钱包阻塞了 `setup`。

新记录 `tmpTest/irish-origin-1798459730321/2.jsonl` 第 73 行的 `ViewSuccess` **实际发出栈**来自 `static/client/slots/shared/2c6e37b73c/f49fdc38eb.a643b.js`（`paytable-rules.js`，456910 字节，`a$ → o0 → M5/H9c`）。它不是前一行菜单请求的回调；该次 `ViewSuccess` 发出在菜单回调之前。原 B 卡住样本第 564 行只有事件与所属上下文，未记录该事件完整的发出栈，不可直接套用新正常样本的发出原因。

### C：已扣款连消，单独验收

原故障 `sid=psid=7081758627202356448`，首笔请求前驱 `id=13753021134959877681`，`tb=12,tw=9.6,blb=99955.6,bl=99953.2`。9 的中奖位置为 `[0,4,6,7,13,14,15,16,17]`；实际消除 `[0,4,6,7,16,17]`，银框 3 由 `ls=2` 降到 1。相同停轴也能正常续转。

- 正常：`LPCNormalGameState` 判断 `nst=4` → `LPCRespinIdleState` → `runPreviousFeatureEffect` → `changeState` → `action` 完成 → `LPCRespinState` → `RequestHandler.doTransactionAPIRequest` → `LPCAPIClient.spin`。
- 卡住：银框、爆炸、前置特效均已回调。钱包先截留再放行，随后 Shell 截留，未进入下一次交易请求。现场 `hasOnHoldTransition=false`、事件队列为空；不是第二笔 Spin 返回 500。其他用户或其他 `psid` 紧邻出现的 Spin 不是本局续转。
- 原 `/tmp/irish-check/` 采集文件现在不可用。可按 `sid` 搜索本机 `logs/main.log` 的 `paid` 和五分钟后 `settle`，日志可能轮转。`test/slots/irish.test.ts` 的 `StalledBoard` 保留了原始 `orl`、`ebb`，可重算服务端盘面，**不能重现当时的 Shell 调用栈**。不要把后续启动样本当成本次付费局的完整网络包。

### D：监听已注册，`Node.dispatchEvent` 没送达

这不是菜单逻辑的结论。复现用的是**未挂入游戏场景的新建节点**，不依赖按钮坐标、父节点、钱包或下注。`tmpTest/irish-delivery-1798462174630/` 第 1 次和第 6 次都进入 `idle`，`held=true`、目标 `action`，引擎没有暂停；第 6 次四个启动接口的 `sameBytesAsFirst` 全是 `true`。真实界面点击只作为外部症状对照，未点击 Spin。

`summary.delivery` 按下表顺序记录每次派发的回调次数。故障样本在点击开始前、回闲后、约 900 ms 后结果一致，故障探针的 `registered=true`，`once` 监听仍在（`kept=true`）。

| 独立测试 | 正常 | 故障 |
| --- | --- | --- |
| `Node.once` + `dispatchEvent` | 1 | 0 |
| `Node.on` + `dispatchEvent` | 1 | 0 |
| `Node.on` + `emit` | 1 | 1 |
| `EventTarget.on` + `emit` | 1 | 1 |

**两个反例把问题分开了。** 第 6 次 `Shell.EnableSleep`、`Wallet.InitWallet`、`Wallet.ProcessWallet`、首次 `Game.RequestGameName` 全返回 `true`，但输入仍然失败；另一组 `irish-dispatch-1798462496614/8.jsonl` 的 A 已经卡在 `setup`，独立节点四项却全正常。不能用“全部为 true”“探针通过”或“进入 idle”单独判定游戏可玩。`emit` 只是隔离对照，不是替代真实输入的修复。

**混淆代码定位（本次导出版本，1 起算的行、列）：** `static/client/slots/shared/c03a2652ad/f5fe73e9f2.508eb.js` 第 1 行第 235878 列是节点 `dispatchEvent` 函数体入口，调用 `m4t` 后归还临时数组，没有显式 `return`。第 253995 列的 `m4t` 在遍历捕获节点前先赋 `event.target`。第 737018、742031 列是其他对象的同名实现，不要混用。正常样本返回 `undefined` 且 `assigned=true`；故障样本返回布尔 `false` 且 `assigned=false`，**不能由这个原始函数正常执行到尾解释**。即便监听器停止冒泡，也解释不了未赋值和外层返回 `false` 同时出现。

**还没拿到 D 的异常函数身份。** `tmpTest/irish-coverage-1798463231873/1.jsonl` 第 463 行是正常基线：对同一独立节点派发 37 次，回调 37 次，Chrome 精确覆盖命中了第 235878、237321、253995 列。它不是故障场次的覆盖率。下一次出现 `[0,0,1,1]` 时先在同一页记录 `dispatchEvent` 是否为实例自有方法、是否等于当时 `Node.prototype.dispatchEvent`、是否匹配原文件中的函数体，以及原生入口和 `m4t` 的实际命中次数。只读比较，不覆盖方法。直至有同场证据，不能断言是某个组件替换了方法，也不能从最后一个相邻事件推定责任模块。

## 已核对的范围

- `tmpTest/irish-source-*` 共 6 组、20 次本地独立有头冷启动：16 次进入 `idle`，3 次 A、1 次 B。A 中只有两次采到 `EnableSleep=false`，另一次没有该回调数据。另有一次正常记录出现 `Game.ViewWarning`。不能将所有 `View*` 事件视为卡死，也不能用样本比例推算生产发生率。
- 每次核对 `verifySession`、`GameName/Get`、`GameInfo/Get`、`Resources/GetByResourcesTypeIds` 四个接口。80 组浏览器与服务端回包逐一关联，均为 HTTP 200，所记录的业务入参和脱敏响应一致，`GameInfo.dt.ls.si` 有 49 个字段。每次 **406 条资源路径及状态码** 清单一致。这不是全部 HTTP 头、凭据、时间和执行顺序逐字节一致的证明。
- `tmpTest/irish-entry-*` 另有 12 次入口对照、48 组协议。原开发入口 3 次、去掉附加品牌组件 6 次、仅保留本机地址适配 3 次。最后一组有 1 次仍停在 `setup → idle`。未见列表失败弹窗拦截。不能据此判定该次属于 A 还是 B：最小入口没有挂载开发层事件诊断。
- 本地导出入口和当前 60 主脚本相同，抽取现场资源中有导出基线的 374 项也逐字节一致。独立页面不依赖大厅或 iframe。服务使用 `openSlots(..., true)` 的 `MemoryStore` 和开发钱包，浏览器使用新上下文，未读写共享 Redis。**上述启动对照未发 Spin**，面板 `MSG 0` 不表示漏抓了下注。
- `tmpTest/irish-compare-*` 是另一组有定时器父事件的独立对照，不与上述两组混合统计。诊断脚本已清理，标准回归脚本不会自动生成这些内部事件和性能时间线。

## 源码证据与未证实项

### `bvframework` 业务栈实测

区分**请求派发栈**与**执行订阅者时的栈**：`B$V` 提交目标，`T_b` 串行执行迁移任务，`V5Z` 注册的两段任务分别发出 `Transition` 和 `Complete`。`T2q` 消费订阅队列，仍被截留的事件未返回完成通知；`T_b` 未走到提交状态的分支。正常组第 445 行 `Complete` 的原始发出栈和第 447 行 `Changed` 的状态提交栈不同，不能把事件总线外层循环的位置当成决策函数。直接给 `51353bae0e.bac06.js` 的闭包加日志时，在登录前即出现 0% 资源加载失败，与游戏开始后的卡死不同；已恢复导出原文件，不能以改包后的加载失败解释原问题。

**优先读 `tmpTest/irish-debug-1798453690317/`。** 这组把 `Transition` 和 `Complete` 的内部派发函数、完成通知、后续执行分别计数。日志 `native.calls` 中的 `transaction.*` 和 `complete.*` 是采集器为这些函数起的标签；不是客户端对外 API 名，也不是按 HTTP 请求计数。范围是页面启动到观察结束，未发 Spin。

| 现场 | `Transition` 发出 / 完成 | `Complete` 发出 / 完成 / 继续 | 最后状态 |
| --- | --- | --- | --- |
| `1.jsonl`：中断 | 1 / 1 | 1 / 0 / 0 | `setup`，目标 `idle` |
| `2.jsonl`：正常 | 2 / 2 | 1 / 1 / 1 | `idle`，目标 `action`，等待输入 |

第 1 次第 9 行已派发 `Complete(idle)`，第 11、13 行分别在微任务和约 300 ms 后仍是原事件、`owner=["Shell"]`，第 14 行 1501 ms 后仍被 Shell 持有，第 15 行为函数计数。第 2 次第 9 行同样派发，随后第 10 行已收到 `Changed(idle)`，第 19 行为计数。两边各四个业务响应与服务日志相符。**缺失的是 `Complete` 派发后的内部完成通知，不是业务入口没有调用。** 这个样本没有记录登录前的校验返回值，不能据此确认触发原因。

有头 Chrome 开发环境，保留原 JS 文件，用公开事件的同步栈与 Chrome 精确函数调用计数交叉核对。`tmpTest/irish-debug-1798452880899/1.jsonl` 正常，`3.jsonl` 卡住。两边均进入 `Transition(idle)`、`Complete(idle)`，栈一致；只有正常组随后收到 `Changed(idle)`，开始等待 `action`。异常组的 `shell transition pending` 指向 `Complete`。这次没有下注。

- `goToStateCallback` 返回的函数正常调用两次、故障一次，差异包含正常组后续的 `action`。**不能把两个阶段的总次数解释成同一事件缺一次完成回调。** 公开 `transitionCompleteCallback` 在这两次启动中均为零，不能据此判定启动异常。现场 `transaction.event.done` 是采集时为一条内部派发分支起的标签，不是所有事件共用的完成计数。
- 原先只在开发入口确认 Shell 持有事件时打印的 `[slots] shell transition pending`（含 `dispatchStack`，每帧为 `[同一栈内脚本序号, 行, 列]`，只保留 blob 脚本的数字位置）已随 60 临时诊断一起删除，仅保留历史现场记录。它是**发出事件时的栈**，不是定时器的栈，也不是 Shell 内部决定截留的栈。旧记录的 `.after.byShell` 读取已消费的队列，不能拿一次 `false` 否定后续确认的截留。
- `tmpTest/irish-debug-1798453016769/4.jsonl` 的 `input dispatch unavailable` 在 autospin 注入前出现，但随后状态机进入 `idle`。这是输入检测与事务进度不一致的反例，未实际点击 Spin，不能据此判断该次按钮是否可用。

### 组件与接入边界

- 60 游戏入口：`static/client/slots/60/assets/main/index.0c46a.js`。共享事件总线：`static/client/slots/shared/984721902a/996b5422dd.aa2d3.js`。事务状态机：`static/client/slots/shared/e02b9bf0d2/51353bae0e.bac06.js`。
- 本次加载了 `static/client/slots/shared/a346494745/a6325fb8fc.17b57.js`。同目录 `31ded3c621.47ee7.map` 的 `file` 与该文件名一致，且与本地导出基线的 map 相同。其 `sources` 包含 `src/verify/host/Listener.ts`、`src/verify/expiry/Listener.ts`、`src/verify/api/Emitter.ts`、`@mobiledev/pg-guardians` 和 `@mobiledev/opus`。`Game.RequestGameName` 参与内部布尔判断，异常事件名与验证相关组件有关联。**名称、源码关联和时间先后不足以确认域名、授权、有效期、API 或其他具体条件失败。** `EnableSleep` 也不能仅按字面解释成系统休眠或 Wake Lock 权限。
- `hall/src/http-handlers.ts` 的 `op=45` 区分开发入口与正式 `gateway.authenticate`、`gateway.getSlotsGameUrl`。`cache/slots/shell.ts` 提供本地开发协议，不等同于供应商正式签发。没有取得可用的正式接入对照，不能声称线上也会复现或使用正式入口必定解决。

## 已修复内容和不应回退的行为

| 位置 | 当前行为 |
| --- | --- |
| `slots/src/http/games.ts`、`slots/src/session/rounds.ts` | v2 `defineLegacyGame.info` 使用 `rounds.play(user)`。60 在期限内从最后已展示的 `sid`、`nst=4/21/22` 恢复普通连消、免费旋转、免费连消。重进不提前结清、不延长原付费请求起算的五分钟期限；幂等重发不重复扣款。 |
| `slots/src/games/aeljl_60/logic.ts`、`slots/src/http/games.ts` | 去掉历史内部字段 `history.freeAt`。v2 `GameInfo` 的当前余额和币种在 `dt.bl/cc`，只在 `dt.ls.si` 返回上一笔结果；`Spin` 使用 `dt.si`。已结局后外部收支可能导致当前余额和上局 `bl` 不同。 |
| `static/client/slots/common/slots-poison-guard.js`、`shared/slot-poison-guard.ts` | 全部游戏共用的防毒脚本（带注释源文件）与渲染注入工具：去注释（保留字符串、模板、正则、ASI 换行）后放到 `<head>` 开头，按 mtime 缓存；各游戏 `index.html` 未改动。 |
| `shared/slot-entry.ts`、`shared/hall-assets.ts` | `mountHallAssets` 渲染 `/<id>/index.html`、`/slots/<id>/index.html` 时统一注入生产需要的 API 同源改写与防毒脚本；生产 HTML 不含任何 dev 注入。开发参数重定向、GO loader/品牌补丁、spin 观察与启动检查留在 `cache/client-web/slots.ts`，仅 dev 动态加载，不进入生产包。 |
| `slots/src/http/handler.ts`、`cache/slots/shell.ts`、`test/browser/check-slots.ts` | 服务端按请求号记录协议；浏览器网络监听早于入场。autospin 仍在出现“开始”按钮后、点击前注入，负责 Spin 与历史，不用它收集登录前事件。 |

**不要把旧版 54 的修复套给 60。** 54 等 v4 普通未结局曾在重进后因中间态无法操作；当前 `defineGame.info` 使用 `settleActive: true`，`Rounds.play` 对选择局有专门条件。旧记录中“所有玩法都在 GameInfo 结清”和“60 自动刷新”的说法不再适用。其他独立问题包括：已 `idle` 但 Cocos 触点派发失败、金龙送宝无效盘面导致 v4 编码错误、67/84/85 等待玩家选择。不能用一个超时判定覆盖所有情形。

## 下一位接手者的检查顺序

1. **先读 A、B 各自的正常对照。** 用相同 `requestId` 对齐浏览器与服务端。按顶层 `ms` 排序，区分已订阅、已派发、已收到完成回调、仍未放行。不要把监听存在、`held=false`、画面已显示或某个 HTTP 200 当成交易完成。
2. **确认毒药防护仍在生效。** 打开任意游戏入口的渲染 HTML 应包含去注释的 `<script id="slots-poison-guard">`（公共源文件 `static/client/slots/common/slots-poison-guard.js`）与 `<script id="slots-api-origin">`；若替换或升级客户端包，需重新定位 opus 的 5 个 View 毒药与 preset-4，验证 `cc.Node.prototype.dispatchEvent` 等原函数未被覆盖、`Game.TransactionState*` 不在 `setTimeout` 回调中新增拦截。不要以“不修改静态包”为由回退本修复；复核接入环境时也不要跳过校验或手动替监听器放行。
3. **单独补 C 的同局证据。** 只在允许下注的隔离测试钱包中操作。用首笔响应 `sid` 找下一笔 `Spin.request.id`；保留 `psid`、`st/nst`、HTTP 响应、原生 `action` 完成与历史 `bd[].tid`。确认已结算但未见历史与尚未结算的区别。禁止直接重放已扣款请求、删除未结局或清共享 Redis。
4. **验收按故障类型分开。** A/B 要从 `setup` 原生进入 `idle`，无人工刷新或放行。C 要看到原客户端自动发出正确前驱的续转并回闲；另验免费 `21/22`、重进、重发、到期只结一次、余额和历史一致。D 既要确认原生节点派发给两类监听器，也要确认游戏内真实输入可用。记录总次数、失败次数和各自证据。只通过 HTTP 回放或几次启动不能宣称 Shell 已修复。

### 命令与采集说明

在仓库根目录执行。下列测试不需要打开外部试玩页：

```bash
node --import tsx --test test/slots/slot-poison-guard.test.ts test/slots/irish.test.ts test/slots/public-responses.test.ts
node --import tsx slots/src/games/aeljl_60/logicTest.ts
```

`test/slots/slot-poison-guard.test.ts` 覆盖去注释（字符串/模板/正则/ASI）、26 款入口 `<head>` 注入、开发壳 `mountDevSlots` 与生产 `mountHallAssets` 的注入差异（生产不含 dev 脚本）以及生产域名/本地地址的 API 同源改写；`test/slots/irish.test.ts` 覆盖原盘重进、幂等、五分钟回收和免费段。60 原始历史回放曾通过 19 个文件、18,540 把。

**以下是会点击 Spin 的大厅回归，不是只读启动采集。** 仅限已授权的独立本地测试环境，使用有头 Chrome 和 `playwright-cli`。先 `npm run dev`，再在另一终端执行 `node --import tsx test/browser/check-slots.ts 60`。脚本对 60 计划进入六次，失败时可能提前结束。不要自动挂机、不要用无头模式、不要操作用户现有页面或请求外部试玩地址。

- 遇到页面卡死或交易异常，脚本停止操作，不再点击返回、刷新或切下一款。导出错误截图和已有记录，打印保留的浏览器会话名和手动关闭命令。不要关闭浏览器或重启正在使用的开发服务。失败时 `BetHistory.cachedOnly=true` 只读取记录器内存，不额外拉取历史；此时 `missing` 不是服务端丢单的证据。
- `60.json` 和 `24.json` 的 `network` 按发送顺序留存请求路径、业务表单、响应头 `X-Slots-Request-Id`、状态、登录公开配置、游戏名、资源、钱包及交易回包。`trace` 中 `networkSeq` 关联网络项，`Spin.link` 关联同一请求的 `seq/id/sid`。`failed` 表示传输失败，`unreadable` 表示读取响应失败，缺少 `status` 仅表示采集结束时没有响应头。脚本结束后才导出文件，进程意外中断时优先查服务端记录。
- `tmpTest/irish-kept-1798455680197/` 独立启动现场：`1.jsonl` 到 `5.jsonl` 正常，`6.jsonl` 第 14 行发出 `Complete(idle)`，第 15 行确认 Shell 持有，后续只读检查仍停在 `setup`。24 组浏览器与服务端记录配对。各轮浏览器表单一致、解码后入参一致、脱敏业务回包一致。不要直接比较 HTTP 字符串表单和服务端解码对象：例如 `GameInfo` 会把 `pf/btt` 转为数字并补 `wk=0_C`。这不能排除会话环境或异步顺序的影响。
- `logs/main.log`：按 `requestId` 查 `slots protocol request`、`slots json`（v2）、`slots proto`（v4）和 `slots web`（开发壳公开配置、钱包、历史、汇总等）。`slots response interrupted` 是服务端未写完连接就关闭；`slots rejected` 可查拒绝原因。日志不可替代资金流水。不要保存令牌、Cookie、签名参数或完整认证请求。
- `groups` 来自 BetHistory。`slots/tests/legacyHistory.ts` 按发起序号、前驱和明细 `tid` 对账。`retries` 是结果相同的幂等重发，`pending` 是未结局，`missing` 是已结但未收到历史。最终两项都应为空；`nst=4/21/22` 即使暂报 `idle` 也不能提前结束验收。
