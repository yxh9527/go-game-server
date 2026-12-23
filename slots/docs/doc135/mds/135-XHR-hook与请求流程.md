# 135（赏金大对决）XHR hook、调用栈与请求流程

日期：2026-12-09　游戏目录：`static/client/elec/135`　脚本：`doc135/script/`

## 1. 结论先讲

| 问题 | 结论 |
| --- | --- |
| 本地资源是否缺 chunk | **不缺**。页面加载的 13 个 blob 模块，长度与本地文件逐一对上（见 §4） |
| 本地进不去的真实原因 | 不是缺文件，是 **API 域名**：游戏拿页面 origin 把首标签换成 `api` 拼域名，`127.0.0.1:11042` → `https://api.0.0.1:11042`，DNS 解析不到。实测不带 `testOnline=1` 时 XHR 打的就是这个域名 |
| 现在的状态 | 已跑通：本地壳 + 线上接口。`testOnline=1` 注入域名改写后登录 200、进主界面、转出 Spin（81 B 请求，464/472 B 响应）；反调试一并关掉（§7） |
| 抓到的明文 | 不是 JSON。`JSON.stringify` / `TextEncoder` 全程零命中，只拦到 protobufjs 的 `"atk: string expected"` → **protobuf 编码后再加密**，`v4/Spin` 请求 81 字节 |

## 2. 接口事实（线上实测）

`POST https://api.xghostx.top/game-api/wild-bounty-sd/v4/Spin`

| 项 | 值 |
| --- | --- |
| 请求头 | `Content-Type: application/octet-stream`、`x-app-trace-id: GDNTSY09`（每次请求变） |
| 请求体 | `Uint8Array`，81 字节 |
| 响应 | `arraybuffer`，348 / 413 / 464 / 471 / 472 / 473 字节不等（随牌面变化） |
| 非加密接口 | `web-api/auth/session/v2/verifySession`、`verifyOperatorPlayerSession`、`web-api/game-proxy/v2/{GameName,Resources,GameWallet}` 都是明文 JSON |

81 字节请求样本（hex，一行）：

```
383931473935386632c8013134356331660130376563e101143036c03201633739396520365f9410ae0036037b3862a93761312a373066183f3566626163023901b03662397a3161436213630a62323930
```

同一条的 ASCII 视图：`891G958f2..145c1f.07ec...06.2.c799e 6_....6.{8b.7a1*70f.?5fbac.9..6b9z1aCb.c.b290`

响应前 48 字节：`300238320718232300c83b993b3b33400066359900000c2354d94d6623667a30019a233a39063b43b10700da03000139`

特征：字节值域集中在 ASCII 区间、无固定块对齐、无明显分组扩散 → 置换 + 注入字节，不是 XOR/流密码/分组加密。真正的字节变换在 §4 的 `0dd866175d` 模块里。

## 3. 调用栈

线上（`sk.xghostx.top/135/index.html`）一次 Spin 的 8 帧：

| 帧 | 函数 | 位置 |
| --- | --- | --- |
| 0 | `stackFrames`（hook 自身） | — |
| 1 | `XMLHttpRequest.send`（hook 包装） | — |
| 2 | `K4I.<computed>.Q9c.<computed>.<computed>` **[as request]** | `blob:b6f2ee8c-…:1:572091` ← 网络层，发请求/发头的地方 |
| 3 | 匿名 | `blob:4ce3d43f-…:1:423437` ← 业务层调用点 |
| 4 | `o_T.<computed>` | `blob:b6f2ee8c-…:1:490454` |
| 5 | `S$W.emit` | `blob:ecc15b60-…:1:930514` ← Cocos 事件派发 |
| 6 | `mainLoop` | `blob:ecc15b60-…:1:192391` ← `cc.Director.mainLoop` |
| 7 | `g8n` | `blob:ecc15b60-…:1:202379` ← `requestAnimationFrame` 回调 |

本地跑同一条链（`127.0.0.1:11042`）：

```
at K4I.<computed>.Q9c.<computed>.<computed> [as request] (blob:.../77ae2b3a-…:1:570449)
at blob:.../e01d2b9b-…:1:190220
at o_T.<computed> (blob:.../77ae2b3a-…:1:490454)
at S$W.emit (blob:.../bce92f92-…:1:930514)
at cc.Director.mainLoop (blob:.../bce92f92-…:1:192391)
at g8n (blob:.../bce92f92-…:1:202379)
```

两个要点：

1. 帧 4/5/6/7 的列号线上线下**完全一致**（490454 / 930514 / 192391 / 202379），说明是同一份代码。
2. 帧 2 线上 572091、本地 570449 —— 同一模块的两个构建（线上壳 `v=2.0.1639`），差 1642 字节。定位时按本地列号走。

`CallSite.getFunction()` 对帧 2–7 全返回 `null`（V8 不给这类闭包帧），所以**不能就地包一层函数**取参数。要么 CDP 断点读 scope，要么按列号离线读源码 —— 后者更稳，因为源码就在本地。

## 4. blob → 本地文件映射（按长度精确相等）

`Debugger.scriptParsed` 拿到 13 个 `blob:` 脚本，`Debugger.getScriptSource` 取长度，与 `static/client/elec/**/*.js` 一一对上：

| 字节数 | 本地文件 | 角色 |
| --- | --- | --- |
| 575254 | `shared/0dd866175d/d22297d156.9858d.js` | **网络层 + 加解密**：`K4I`/`Q9c`/`o_T`/`K$U`（字符串表）都在这里；帧 2/4 的宿主 |
| 1901069 | `shared/c03a2652ad/f5fe73e9f2.508eb.js` | Cocos 引擎 + 事件系统 `S$W`（帧 5/6/7） |
| 969951 | `shared/984721902a/996b5422dd.27a51.js` | 启动清单 |
| 884728 | `shared/4528468aab/1f2f9a3fb1.45a98.js` | protobufjs 运行时 |
| 661903 | `shared/b4d9192613/321ac46ae6.1a76f.js` | 字节变换相关（`Y$d`/`K7r`/`q5i`） |
| 611771 | `shared/75d1870451/138d6fc1af.a8406.js` | |
| 591646 | `shared/c2fc9a6814/162097d11e.8f1c9.js` | |
| 554453 | `shared/0b68fe0fe5/c62aea7306.c4e1c.js` | |
| 445657 | `shared/72c6a58ab7/463dacb6d8.747d4.js` | |
| 356443 | `shared/65d1a9fde7/1130298730.c6a77.js` | |
| 247980 | `shared/fdcbe10535/2413590c9a.30942.js` | |
| 212546 | `shared/8487273957/05ca4ec4de.3aadf.js` | |
| 2569237 | `135/assets/main/index.7a513.js` | 游戏主包（`C8(...)` 那套访问器） |

结论：**加解密栈在本地是完整的**，不依赖线上。`shared/0dd866175d` 里 `K4I` 出现 679 次、`Q9c` 9 次、`o_T` 33 次，`K$U.U2q/R8D/G0a` 是状态化字符串表。

## 5. 请求流程

```mermaid
sequenceDiagram
  participant UI as 游戏 UI（canvas）
  participant Biz as 业务层 (4ce3d43f / 匿名帧)
  participant Ser as Serializer (0dd866175d)
  participant Enc as 字节变换 P4 (0dd866175d)
  participant XHR as K4I.request → XMLHttpRequest
  participant API as api.xghostx.top

  UI->>Biz: 点转盘 → 组装 Spin 参数（atk/id/wk/cs/btt…）
  Biz->>Ser: encode(messageType, payload, ctx)
  Ser->>Enc: protobuf 编码 → 81 字节 → 置换 + 注入 1 字节
  Enc-->>Ser: wire bytes
  Ser->>XHR: send(Uint8Array[81])
  XHR->>API: POST /game-api/wild-bounty-sd/v4/Spin
  API-->>XHR: arraybuffer 348~473 字节
  XHR->>Ser: decode()
  Ser-->>Biz: 结果对象
  Biz-->>UI: 播动画
```

明文侧证据：全程只有 protobufjs 的类型错误字符串（`atk: string expected`）被 `JSON.stringify` 钩子捕获，说明 protobuf 的 `verify`/`fromObject` 在校验字段，编码入口是 `Serializer.encode(type, payload, root)`。

## 6. 本地跑起来（已跑通）

入口：本地壳 + 线上接口，靠 URL 参数 `testOnline=1` 打开改写；资产仍走本地 `or`：

```
http://127.0.0.1:11042/135/index.html?l=zh&ot=<ot>&ops=<ops>&btt=1
  &or=%2F%2F127.0.0.1%3A11042&gdid=2196&ogid=135&gid=135&tid=<tid>&uid=<uid>
  &vv=45e883&vh=verify.pgsoft3.com&__hv=<hv>&pop=0&merchant=<merchant>
  &loadingStyle=go&testOnline=1
```

参数语义：

| 参数 | 作用 |
| --- | --- |
| `or=//127.0.0.1:11042` | 资源（`common/`、`shared/`、`assets/`）走本地 |
| `testOnline=1` | 接口固定打到 `https://api.xghostx.top`；不带这个参数则完全不接管，游戏会去请求 `api.0.0.1:11042` |

服务端改动（`shared/hall-assets.ts`）：

- 新增 `elecDevPatch()`：在本地电子游戏壳的 `<head>` 注入脚本。`testOnline=1` 时把 `https://api.<任意主机>` 改写成 `https://api.xghostx.top`（`GOGAME_ELEC_API_ORIGIN` 可覆盖），置 `window.__ZSG_MULTI_DOCK__=true` 关掉 multi-dock 的商户轮询，并中和反调试（§7）。
- `mountHallAssets()` 里对 `client/elec/<数字>/index.html` 走"读一次 + 按 mtime 缓存"的注入分支，其余静态资源仍由 `express.static` 提供。
- 只在 dev 且本地存在 `static/client/elec` 时挂载，生产行为不变。

验证结果（2026-12-10，换成新 token 后）：

| 检查 | 结果 |
| --- | --- |
| 不带 `testOnline=1` | XHR 打 `https://api.0.0.1:11042/...`，`Invalid URL`，进不去 |
| 带 `testOnline=1` | 打 `https://api.xghostx.top/...`，登录 200、进主界面、能转 |
| 接口序列 | `verifyOperatorPlayerSession` → `GameName/Get` → `GameInfo/Get` → `Resources/GetByResourcesTypeIds` → `GameWallet/Get` → `Spin` |
| Spin | 请求 63 B（首转）/ 81 B，响应 464/472 B，多次连转稳定 |

顺带补的上游资源：`135/41ac9fee72.8ca1d.png`（线上 404 的一批图标里唯一存在的），已放进 `static/client/elec/135/`；`4918354a3b.926a0.png`、`81572f72b3.829b9.png` 上游本身 404，不用管。`static/` 在 `.gitignore` 里，不随仓库发布。

## 7. 反调试（已关掉）

机制查清了。每个 shared chunk 里各有一段 javascript-obfuscator 的 `debugProtection`：

```js
setInterval("(function(a){return function(a){return Function('Function(\"debugger;'+a+'\")()')}(a)})(Math.random().toString())();" + …, 1000 * n)
```

即定时用 `Function("debugger;0.<随机数>")()` 造一个带 `debugger` 语句的函数并立刻执行。实测 15 秒内被构造 21 次，全部走**全局 `Function` 绑定**（`Function.prototype.constructor` 直调 0 次、`eval` 0 次）。

同一段里还有一处只做 `toString` 的检查：`var f=function(){debugger;}; /debugger/.test(f + '')`，它靠"函数源码里还有 debugger 这个词"判断代码没被改过，所以**不能把词删掉**。

注入的做法（`shared/hall-assets.ts` 的 `elecDevPatch`）：

```js
var Guarded=function(){var a=[].slice.call(arguments);var s=a.length?a[a.length-1]:null;
  if(typeof s==="string"&&s.indexOf("debugger")!==-1)a[a.length-1]=s.replace(/debugger/g,"/*debugger*/");
  return Native.apply(null,a);};
Guarded.prototype=Native.prototype;
Object.defineProperty(Function.prototype,"constructor",{configurable:true,writable:true,value:Guarded});
window.Function=Guarded;
```

把 `debugger` 变成注释：源码里词还在（`Function('debugger;1').toString()` → `/*debugger*/;1`），tamper 检查照过，但不再停顿。

注意：**必须同时改 `Function.prototype.constructor`**。只替换 `window.Function` 时页面会在十几秒内自我关闭（实测两次），两条路径保持一致后正常。

验证：外挂 CDP `Debugger.enable` 后观察 6 秒，`Debugger.paused` **0 次**；同时连转 4 次 Spin 全部 200。

人工调试的等效做法：Sources → 目标脚本右键 **Add script to ignore list**（或被 ignore list 正则 `blob:.*` 覆盖）。DevTools 的「停用断点」(Ctrl+F8) 对它**无效**，那只停你手下的断点。

## 8. 下一步（加解密本体）

调试障碍已清（§6 能进、§7 不停顿），现在可以在本地打断点了。

1. 断点位置：`shared/0dd866175d/d22297d156.9858d.js:570449`（`K4I.<computed>.Q9c` 的 `send` 包装），进到 `:572091` 的加密函数。断下来看 `arguments`、`this` 上的表，不用再靠 blob 反推。
2. `q5i`/`K7r`/`Y$d` 在 `shared/b4d9192613`，是置换表的来源，与 §2 的"字节值域不变"一致。
3. 验收向量（已抓到，可直接复用）：`81 B 明文 → 81 B 密文`，见 §2 hex；响应 `348/464/472 B`。

## 9. 脚本

| 文件 | 作用 |
| --- | --- |
| `doc135/script/xhr-hook-135.js` | `playwright-cli run-code` 注入 XHR/fetch 钩子，记录 body(base64)、响应、请求头、`send()` 调用栈 |
| `doc135/script/spin-135.js` | 点开始 + 关弹窗 + 转 3 次，回读 `window.__net` 里的 Spin 摘要 |
| `doc135/script/pw-antidebug-135.cjs` | 独立 Playwright 驱动：统计 `debugger;` 桩的构造路径（`Function` / `Function.prototype.constructor` / `eval`），带 `strip` 模式做对照 |
| `doc135/script/pw-play-135.cjs` | 端到端：进游戏 + 转两次，读接口序列与请求体长度，并数挂上 `Debugger` 后 6 秒内的 `paused` 次数（应为空） |

读数据：`playwright-cli --raw eval "JSON.stringify(window.__net.filter(r=>/v4\/Spin/.test(r.url)))"`。
注意：`run-code` 里不要 `require`（沙箱没有 fs），落盘靠外部命令重定向；需要 `require` 的场景用 `doc135/script/*.cjs` 直接 `node` 跑。
