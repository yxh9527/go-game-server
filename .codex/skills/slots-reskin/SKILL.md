---
name: slots-reskin
description: Reskin or replace resources in an exported slot game bundle without breaking Cocos prefabs, atlas frames, or PG shell branding. Use when swapping old/new game art, replacing PG logos with GO branding, merging atlas frame geometry, or verifying a local reskin in a headed browser without a localhost static port.
---

# Slots Reskin / Resource Replacement

目标：把导出的新版游戏改造成另一套皮肤或品牌，同时保持新版 prefab 节点、脚本和协议兼容。核心原则：**先分层，再映射，最后在真实页面上验证**，不要按文件名直接覆盖。

## 资源分层

| 层 | 典型位置 | 特点 |
| --- | --- | --- |
| 入口 HTML / shell DOM | `entry/index.html` 或 `/84/index.html` | 加载页 logo 常是运行时生成的 SVG/DOM，不一定是图片文件 |
| shell 共享图片 | `shared/<moduleHash>/*.png` | `main_res`、`copyright`、`footer` 等，按 manifest/key 映射 |
| 游戏根资源 | `/84/*.jpg`, `/84/*.png`, `/84/*.json` | 启动图、背景、图标、locale |
| Cocos main bundle | `84/assets/main/index.*.js`, `native/*` | 游戏主逻辑和启动图 |
| Cocos resources bundle | `84/assets/resources/config.*.json`、`import/**/*.json`、`native/**/*` | prefab、贴图、SpriteFrame、音频、字体 |
| API | `api.*` | 改皮肤时继续请求原 API，不要为了本地测试改业务协议 |

## 标准流程

1. **同时导出目标参考包和待改包**
   - 目标参考包用于取旧图、旧帧坐标、旧品牌图。
   - 待改包保持新结构；不要整包替换，否则新代码找不到新节点。
   - 用 `slots-export` 导出资源，并记录 `shell-urls.json`、`download-summary.json`。

2. **先做文件清单，不要按文件名猜**
   - native 资源以 `uuid.versionHash.ext` 命名；新旧版本 hash 可能不同，必须按 UUID 配对。
   - prefab/import 的 packed key（如 `0308fb880.0934c`）可能重新打包或分组变化，不能只按 packed key 匹配。
   - 先比较同 UUID native 图片的尺寸和字节内容；尺寸变化是高风险信号。

3. **贴图替换规则**
   - 尺寸相同且帧引用稳定：可按 UUID 替换图片。
   - 尺寸不同或布局不同：**不能只换 PNG**，必须同时处理引用它的 SpriteFrame/prefab 帧，或者保留新版贴图。
   - prefab 优先保留新版结构，只把旧版 frame 几何移植到新版：`rect`、`offset`、`rotated`、`originalSize`、`capInsets`，按 frame name 匹配。
   - **`rotated` 缺省是 false**：Cocos 导出的旧 JSON 对未旋转帧常省略 `rotated`，新 JSON 可能显式写 `rotated: 1`。合并时必须按默认值比较 `frame.get("rotated", 0) !== ref.get("rotated", 0)`，旧版没有该键时删除新版的 `rotated`（或写 0），否则会残留旋转帧并显示旋转错位/脏图（如 `info_bar_shadow`、cannon 帧）。
   - 合并后要对所有 old/new 共有 import 做一次 frame 几何 diff（按 name 比 rect/offset/rotated/originalSize/capInsets，旧值缺省旋转按 false），必须为 0 才验收；只抽查个别 prefab 会漏掉未旋转盖掉旋转的帧。
   - 验证替换后的画面若仍出现旧图/旧帧，先清 CacheStorage（本例缓存 key 为 `FCGame/84` 等）或换新 profile 再测；不要把缓存旧数据当成新资源没生效。
   - 若新旧帧名本身变了（例如旧 `btn_minus`、新 `button_minus`），同名合并会漏掉；要么做显式语义映射，要么保留新版这套 UI。
   - `rotated: 1` 的帧存储方向是旋转过的：先读取旧帧的 `rotated`，按旋转后的存储方向修改像素，保持原矩形和旋转标记不变。

4. **品牌替换：先用运行时定位，再改文件**
   - 不要猜 HUD/菜单里的 PG 在哪个 PNG。
   - 在 Cocos 运行时遍历场景节点，读取每个节点的 `cc.Sprite.spriteFrame`：
     ```js
     const scene = cc.director.getScene();
     // walk scene.children; node.getComponent(cc.Sprite).spriteFrame
     // sf.name, sf.getRect(), sf.getTexture().url / .name
     ```
   - 找到节点（如 `pg_logo_white`）使用的真实贴图和帧 rect 后，再改对应 native 文件和帧区域。
   - 加载页 logo/启动页若来自 GoGame 老加载器，**优先复制并接入原版加载器代码**，不要自己重写动画。典型文件：`i1uo4u1w.css`、`i1uo4u1w-has.js`、`fluorescent-progress.js`、`common.js`、`go_brand_loader.js`、`loading_bg.png`。
   - **GO 旧皮肤没有英文版背景图时**（旧包根目录通常只有一张中文竖版背景，或第二张实际是葡语/西语，不能当作英文）：不要直接把新版线上英文背景当作 GO 旧皮肤英文背景。使用 `.codex/skills/translate-image-en` 生成——以**旧版 GO 中文背景图**作为中文原图/构图底图，以**新版线上英文背景图**作为英文文案参考，必须提供按中文原图实测坐标的 `--layout`，只替换文字，保留 GO 旧图背景、构图和像素尺寸。该技能依赖原始英文图做翻译/分色参考，不能只拿中文图自行翻译。验收尺寸、英文拼写与换行、关键词分色、旧中文是否清干净、背景接缝。
   - 一张背景有标题 + 下方多行宣传文案时，一次 `--layout` 多 box 可能只渲染标题而漏掉副文案：将漏掉的文案区单独作为一个 box，以原中文图 + 英文参考另生成一张，再把该 box 区域（带 3px 羽化蒙版）合到已生成标题的输出上；逐行仍漏时可拆成每行一个 box。最终必须打开图片核对所有英文行都在且无旧中文残留，再写入目标背景文件（先备份线上英文原图）。示例：135 用旧 `8252d75a65.b2505.jpg` + 线上英文 `941698fac7.859b6.jpg`；24 用旧 `9fb181325b.41e5d.jpg` + 线上 `1b71688546.56e0c.jpg`；48 用旧 `ab5327723b.f0564.jpg` + 线上 `91460fd71b.2e933.jpg`（标题与副文案分区生成后合成）。
   - **只翻译旧图上的文字，不要照搬英文参考图的牌匾/Logo 造型和位置**：`--layout` 的 title box 要紧贴旧中文实际字形区域（不要框到整个牌匾及下方人物），style 明确要求保留旧木牌边框、骷髅/大炮/皇冠等原始装饰和位置，只把中文字换成英文参考的文案、沿旧中文的金色 3D 字风格排版；不要在 prompt 中要求画英文参考的红色缎带、新盾牌或重新设计 logo，否则模型会把参考图的标题造型套上去，导致顶部标题变大、位移、切边，被用户看出“给了英文版的位置”。生成后与旧中文图并排对比标题控制点（x/y 范围、牌匾边框是否一致），再做最终合成。54 案例：旧 `1ed7308ed9.1be5f.jpg` 木牌 + 线上英文 `51e9525830.c3e84.jpg` 文案；标题按旧木牌内字形框 `[72,165,688,370]` 重画 `Captain's\nBounty`，保留旧木牌/骷髅/大炮，未采用参考图的盾牌+红缎带。60 案例：旧 `eafa3e4e6d.d0252.jpg` + 线上英文 `fcab1ebbe7.b7a8f.jpg`；标题和副文案分别单 box 生成后合成（标题 `Leprechaun\nRiches`，三行 `WIN WITH / WILDS-ON-THE-WAY / AND FREE SPINS!`），逐字核对参考文案与分色（首/末行金、中间行绿），保留旧大树/彩虹/金币构图与原字形位置；旧包另一张 `3201882fea.f8cfc.jpg` 实际为葡语，不能当作英文。
   - **合成时不要用内缩+羽化的蒙版切到字形**：生成图区域粘贴到成品时，必须先量出英文实际字形边界；若羽化/内缩蒙版进入英文笔画，会把顶部/底部/右边单词切掉（48 的 `Fortune` 底部、54 的 `spins!` 右边感叹号、60 的 `WIN WITH` 顶行、54 首版牌匾位置等都曾出问题）。安全做法：将模型输出的完整生成 box 直接硬贴回（不留内缩），或先把 `--layout` 的 box 放大到字形四周都有 ≥8px 空白，再只对空白边缘做羽化；必要时拆成标题/副文案两个独立单 box 图，各自取完整 box 合成。最终必须打开完整成品逐行检查每个单词、尾标点、上下左右均未裁切，并在真实页面刷新确认（清 CacheStorage）。48 标题框需放大到 `[20,195,736,625]`，54 文案框需放大到 `[55,900,720,1110]` 才能不让模型/蒙版裁字。
   - 原版 `go_brand_loader.js` 会把新版 shell 的 `#svg-logo`（PG SVG paths）改成多色 GO 点阵，并生成“玩出精彩 赢得可能”等文案（实际 DOM 文本节点为 `玩 出 精 彩   赢 得 可 能`，在 `pre.sp9uvsf` 中）。不要再用自定义脚本覆盖 `#svg-logo.innerHTML`，否则会把原版点阵、文案和动画替换成静态图。
   - **加载页标语必须按语言切换**：原 loader 把中文标语写死在脚本里，`l=en` 会错误显示中文。由共享 `common/go_brand_patch.js` 读取 URL `l`/`locale`（或 `html lang`），`en` 时把 `.i1uo4u1w` 内匹配 `/玩\s*出\s*精\s*彩\s*赢\s*得\s*可\s*能/` 的文本节点替换为英文（示例：`PLAY TO SHINE   WIN POSSIBILITIES`，给 `pre.sp9uvsf` 设 white-space:nowrap 与紧凑字号/字距），`zh` 保持中文。loader 会动态重建/重写 DOM，必须同时用 `MutationObserver`（childList/characterData/subtree）和定时器持续纠正；同步到每个换皮游戏的 `tmpTest/<game>/files/static.eajzzxhro.com/common/go_brand_patch.js`。
   - 不要在 logo 上叠 `filter: hue-rotate(...) drop-shadow(...)` 之类自定义滤镜；会出现光晕并破坏原版动画。需要变色时先从原版代码中找真实实现（原 loader / shell 的 SVG path、CSS 或 JS 动画），没有就先用原版源码，不要自创近似效果。
   - 新 shell 下使用老加载器时，必须同时带上老 `index.html` 里的浅色背景规则（如 `.i12x2bay{background:linear-gradient(180deg,#FCFEFF 0%,#F2F9FC 55%,#EBF0FB 100%)}` 以及 `html,body{background:#f2f9fc}`）和 `loading_bg.png`，否则会露出新版黑色背景。
   - 启动页覆盖层要等加载页 logo/布局就绪后再撤，避免先显示 GO 后闪过原版黑色 PG 启动页；同时清理原版 `pre.sp9uvsf` 等残留文案。
   - 老 GoGame `common/multi-dock.js` 在新 shell 可能弹出“游戏列表加载失败请重试”：**不能只用 CSS 隐藏**。`multi-dock.js` 的全局输入拦截器是否激活看的是 `listFailPop.classList.contains('show')`，不是元素是否可见；它会在 `window` capture 阶段对 `pointerdown/mousedown/pointerup/mouseup/click/touchstart/...` 调用 `preventDefault + stopPropagation + stopImmediatePropagation`。弹窗即使 `display:none`，只要还挂着 `.show`，Cocos canvas 的所有点击都会被吞掉，表现为“hover 正常、按钮点不动”。
   - 正确屏蔽列表失败弹窗：除了设 `display:none !important; visibility:hidden !important; pointer-events:none !important`，还必须**移除 `#zsg-md-listfail` 的 `show` class**，并用 `MutationObserver`（attributes/class）+ 定时器兜底持续清理，防止 multi-dock 后续重新加 `.show`；不要碰其他真正需要交互的弹窗（lowBal/exit/spin/bet）。
   - 多语言 `l=en` 与 `l=zh` 请求的资源集合可能不同，而且**zh 导出快照也可能缺按需页面资源**（例如 zh Paytable 的 `84/*.json/css/png`），不能认为 zh 一定齐全。切语言后出现 cc 起不来、启动按钮不出现或 `C1009`，都按 route 404 补；补资源通过线上 `shell.fetch` 获取带签名 URL 的字节写回本地路径，不需要从 `static/client/elec` 参考包补；参考包只用于旧皮肤素材。**zh 和 en 两个语言都必须分别把启动页、游戏、历史列表/详情、Paytable、Rules、菜单等实际点一遍，缺一不可。**
   - **按功能页面补缺失资源（通用方法，不按文件名猜）**：
     1. 用 headed route 窗口把目标语言/功能实际点一遍（启动页、游戏、历史列表/详情、Paytable、Rules、菜单等），route 记录所有本地 404 路径。
     2. 区分无关噪声（favicon、service-worker 等）与页面关键资源；关键资源 404 是 `C1009`、白屏、按钮不出现、旧图的直接原因。
     3. 对缺失资源用线上 `shell.fetch` 取带签名的 URL，再把字节写回 `tmpTest/.../<host>/<path>` 对应本地路径；不从 `static/client/elec` 参考包补。
     4. 对有 Retry 的页面点 Retry 重新跑，**一次 Retry 常只暴露下一批缺失**（典型 json → css → png 阶梯）；循环“查 404 → 补本地 → Retry”直到没有新 404 且页面正文/状态正常。
     5. 每次补资源都要在真实 headed 页面走完整操作验收，不能只看文件复制成功或 `200` 日志。84 的具体文件清单只放在 `references/elec84-reskin-case.md` 作为案例，不作为通用规则。
   - 排查/操作复用同一个 headed 窗口：不要在每次测试后自动关闭窗口，也不要为用户增加 `127.0.0.1` HTTP 控制端口（用户明确反感时尤其禁止）。需要命令控制时可用无网络的文件命令（如 `/tmp/go84.cmd` → `/tmp/go84.out`、`/tmp/go84.log`），或保留窗口让用户在页面操作；只操作自己的单窗口，禁止批量关闭其他会话。
   - 84 英文版打开历史列表点击的是游戏内底部 `WIN` 金额（Cocos `win_button` / `WinAmountAction`），不是设置菜单；点击坐标应通过 `#GameCanvas` 的 `getBoundingClientRect()` 或 Cocos 节点世界坐标换算，窗口尺寸变化时不要用固定比例/固定像素。历史记录行在 `#user-profile-history-internal-page` 的 `.g1hudylv` 行（scroll 容器是 `.history.regular`，不要点容器中心；点行区域/右侧箭头），点击后进入详情。
   - 提取目标截图中的品牌 logo 时，可按背景色差做透明化：深色背景上用亮度/色差阈值生成 alpha，保存为独立 PNG；但这只作为原版 loader 不可用时的兜底，不要覆盖原版 SVG 生成流程。
   - 启动/加载页背景常在 DOM 里表现为 `#splash` / `#background-img` 的 `background-image: url("blob:https://...")`：这不是文件路径，是 shell 运行时通过 `URL.createObjectURL` 从源 JPG 生成的 blob。源文件换了（例如 `84/e4cdde2e06.8dfc4.jpg`）但页面仍显示旧图时，先怀疑旧页面/旧 profile 的 CacheStorage 或内存缓存仍返回旧 blob；用新的 headed 浏览器上下文打开本地 route（或用 `caches.delete` 清空）验证，不要继续换错图片或误判没引用。 

5. **备份与可重复脚本**
   - 第一次覆盖文件前备份到 `backup_original/<相对路径>`。
   - 把替换步骤写进可重复运行的脚本；脚本必须跳过已确认不能覆盖的新版 atlas。
   - 不要用一次性手工覆盖后不留脚本，否则无法复现。

6. **验证：用 Playwright route 拦截，不要默认用 localhost 静态端口**

   自动化验证直接拦截 URL，不依赖静态端口。**关键：`context.route` 必须在 `page.goto` 之前注册**：

   ```js
   const MIME = {
     ".html": "text/html; charset=utf-8", ".js": "application/javascript",
     ".json": "application/json", ".css": "text/css",
     ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
     ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
   };
   const FILES = path.join(ROOT, "tmpTest/84/files/static.eajzzxhro.com");
   const ENTRY = path.join(ROOT, "tmpTest/84/entry");

   function localFile(urlPath) {
     const rel = decodeURIComponent(urlPath).replace(/^\//, "");
     return path.join(FILES, rel);
   }
   function fulfillFile(route, file) {
     if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
     return route.fulfill({
       status: 200,
       contentType: MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
       body: fs.readFileSync(file),
     });
   }

   const context = await browser.newContext();
   await context.route("**/*", async route => {
     const u = new URL(route.request().url());
     // 1) 入口页：返回本地 entry/index.html，并注入品牌/测试脚本
     if (u.hostname === "m.eajzzxhro.com") {
       if (u.pathname === "/84/index.html" || u.pathname === "/84/") {
         const html = fs.readFileSync(path.join(ENTRY, "index.html"), "utf8")
           .replace("</body>", `${GO_BRAND_PATCH}</body>`);
         return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
       }
       if (u.pathname === "/loader/04.js") {
         return fulfillFile(route, path.join(ENTRY, "04.js"));
       }
       return fulfillFile(route, localFile(u.pathname));
     }
     // 2) 静态资源 host：所有资源都落到本地 files/<host>/ 目录
     if (u.hostname === "static.eajzzxhro.com") {
       return fulfillFile(route, localFile(u.pathname));
     }
     // 3) API 继续走真实后端；不要拦成本地空响应
     if (/^api\./.test(u.hostname)) {
       return route.continue({ url: `https://api.eajzzxhro.com${u.pathname}${u.search}` });
     }
     return route.continue();
   });
   await page.goto(ENTRY_URL, { waitUntil: "domcontentloaded" });
   ```

   - 映射关系要按实际 host 调整：入口页 host 返回本地 `entry/index.html`；`static.*` host 返回 `files/<host>/**`；其他相对资源路径按同一套 `localFile` 映射。
   - 页面地址栏仍显示原线上 URL（如 `https://m.eajzzxhro.com/84/index.html?...`），但 HTML/JS/JSON/PNG/JPG/MP3 全部由 route 返回本地 `tmpTest` 文件，**不是线上请求，也不是 `static/client/elec`**。
   - 需要在日志里确认走的确实是本地：在 route 中记录 `u.pathname` 并检查 `tmpTest/...` 文件是否被命中。
   - 验证步骤：等待 `cc.ENGINE_VERSION` → 等待 `#__startedButton` → 点击 → 等游戏画面 → 分别截加载页和游戏页 → 检查控制台错误。
   - 需要给用户 headed 展示时，用同一个拦截脚本加 `--show`（截图完成后 `await new Promise(() => {})` 保持进程和浏览器窗口），只控制和关闭自己打开的浏览器。
   - 完整模板见 `references/playwright-local-route.md`；不要让用户对比未验证的 `testOnline=1` / 本地静态服务页面，devPatch 路径可能有运行时异常或卡死。

## 验收清单（每次换皮/补资源必须实际执行）

验收不是“文件已复制/某一页截图正常”，而是在**同一个 headed route 窗口**里把用户会走的完整路径实际操作一遍并留下证据（截图 + 状态 JSON + route 404 日志）。没有执行到的验收项不能报告完成。

1. **启动/加载页**
   - `l=zh` 与 `l=en` 分别打开本地 route 页面（线上 URL + route 拦截 `tmpTest` 文件），不是只测一个语言；**zh 和 en 都要分别完成下面的游戏/历史/Paytable/Rules 验收**。
   - 启动页显示目标背景/logo/文案；过渡到加载页时不再闪回原版黑色 PG 页，不留 `pre.sp9uvsf` 等旧文案。
   - 背景图以 `blob:` 出现时用新的 headed profile/清 CacheStorage 验证，不以旧窗口缓存画面判断。
   - 任一语言 Paytable/Rules/History 若有 `C1009`，按该语言该页面的 route 404 从线上补齐，再用同语言同一窗口点 Retry/重进验收。
2. **入口与初始化**
   - 页面状态达到 `cc.ENGINE_VERSION === "2.4.14"`（或该包对应版本）、`#svg-logo` 已生成、`#__startedButton` 可见；控制台无 `pageerror`。
   - 页面中没有仍带 `.show` 的 `#zsg-md-listfail`；`listfail` class 为空/无捕获拦截，避免 canvas 点击被吞。
   - 启动按钮能被真实点击并进入游戏画面；不是只等到 button 出现。
3. **游戏交互**
   - 实际点击 Spin（优先用 Cocos 节点世界坐标/`#GameCanvas` rect 换算的坐标），确认余额/次数/转轮/结果发生变化；不是只做 hover。
   - 确认底部按钮（menu/spin/minus/plus/turbo 等）至少一次真实 click 生效；只在 hover 生效不算通过。
   - 窗口尺寸变化后重新算坐标，不用固定像素/比例；点击不能落到 A 符号或空白。
4. **历史记录**
   - 跑一局 spin → 点游戏内 `WIN` 金额（`win_button`/WinAmountAction）打开 Game History。
   - 列表出现本次记录；点击记录行（行元素，不是 `.history.regular` 滚动容器中心）进入详情。
   - 详情显示 Transaction/Bet/Profit/Payout/Round 等真实内容，不出现 `Loading resources failed (C1009)`。
5. **Paytable / Rules / 菜单**
   - 点游戏内 `MenuIcon` 打开 user-profile → `#user-profile-paytable-button` → 显示 Paytable 正文/赔付表且无 `C1009`。
   - `#user-profile-rules-button` → 显示规则正文且无 `C1009`。
   - 有 Retry 的页面必须循环“点 Retry → 查 404 → 从线上补 → 再点 Retry”，直到连续无新缺失、`hasC1009 === false`；不能补到一半就报完成。
6. **资源日志**
   - route 记录的关键资源 404 为 0；允许的噪声仅限已知 favicon/service-worker 等无关项，并在报告中明确列出。
   - 页面状态 `missing` 只包含允许项；无 `pageerror`；每个新补资源都能由 route 从本地 `tmpTest` 命中，来源是从线上 `shell.fetch` 取回而非参考旧包。
   - 文件是否 `200` 不等于验收通过，以页面实际正文/行为为准。
7. **视觉与范围**
   - 对目标截图/参考页面比较：背景、logo、HUD、符号、页脚、文案方向正确；没有光晕/拉伸/错帧/旧图。
   - 只改用户要求的语言/页面；例如只换英文背景时中文 `c425...` 必须保持原样，除非用户明确要求一起换。
8. **单窗口与收尾**
   - 全程只操作自己启动的一个 headed 窗口；不要自动 `browser.close()`，不要关闭其他挂机会话，不要新增用户未要求的 `127.0.0.1` 控制端口。
   - 需要脚本驱动时使用无网络文件命令或让用户在页面操作，保留窗口给用户；最终验收证据（状态、截图、404 日志）输出在报告里。

## 常见故障与判断

| 现象 | 优先检查 |
| --- | --- |
| 贴图换了但 HUD 图标/按钮消失 | 新版 prefab 用的是新版帧布局，旧图尺寸不同；不要覆盖 940x608 这类新版 atlas |
| 改了贴图，页面仍显示旧 logo | 改错资源；用 `cc.Sprite.spriteFrame.getTexture().url/name` 和 `getRect()` 确认实际贴图与帧 |
| 加载页 logo 仍是 PG | 先确认是否已接入原版 GoGame loader（`go_brand_loader.js` + 旧 common CSS/JS）；不要用自定义 `#svg-logo.innerHTML` 覆盖原版 GO SVG |
| 启动页 GO logo 有光晕 / 不会变色 / 颜色不对 | 可能自定义脚本覆盖了原版 SVG，或加了 `drop-shadow/hue-rotate`；移除覆盖，直接复用原版 loader 生成的 SVG paths 和原版动画 |
| 启动页背景是黑色、两边黑边 | 缺老 `index.html` 的 `.i12x2bay` 浅色渐变和 `loading_bg.png`；补上原版 CSS |
 | 出现“游戏列表加载失败请重试”弹窗 | 老 `multi-dock.js` 的 `#zsg-md-listfail`；CSS 隐藏不够，必须移除 `.show` class 并持续清理，否则全局捕获监听吞掉所有 canvas 点击 |
 | hover 正常但按钮/Spin 点不动 | 检查 `#zsg-md-listfail` 是否仍有 `.show`；`multi-dock.js` 全局 listener 会阻断 pointer/mouse click，但 `mousemove` 未被列入所以 hover 仍生效 |
 | 切到 `l=en` 进不去 / 按钮/启动按钮不出现 | 本地只导出了 zh 资源；看 404 的 en 专属资源，通过线上 `shell.fetch` 补回本地，不要只抄 static elec |
 | 文件已替换但刷新后背景仍是旧图 | DOM 背景是 `blob:`（`#splash`/`#background-img`），shell 可能用 CacheStorage 缓存旧 blob；清缓存或换新浏览器 profile 验证，并确认源 JPG 路径（例 en 是 `84/e4cdde2e06.8dfc4.jpg`） |
 | 英文版进入游戏/历史列表正常，但点历史详情报 `C1009` | 缺 en 专属 history 资源；看 route 404，从线上 shell.fetch 补 `84/*.png` / `84/*.json`（案例：`c4c69e159e.b97c9.png`、`525e647898.cb139.json`、`c9612d0132.f7f82.json`） |
 | 英文版 Paytable / Rules 报 `C1009` | 同样缺 en 专属资源；点 Retry 会依次暴露 json/css/png 多批缺失，按 404 循环从线上补齐直到 `hasC1009=false` |
 | GO 旧皮肤缺英文背景图 | 旧根目录只有一张中文竖图，不能一直拿新版线上英文图冒充；用 `.codex/skills/translate-image-en` 以旧中文图为底、线上英文图作英文参考，带 `--layout` 只换文字生成 GO 英文背景 |
 | 中文版 Paytable / Rules 报 `C1009` | zh 导出快照也可能缺按需资源；同样按 route 404 从线上补，不能只看 en 或假设 zh 齐全；案例 zh Paytable 缺 `84/ea2bb240bd.36fb7.json`、`84/1ed1c92f5f.1ed77.css`、`84/414f8fd00f.b805f.png` |
 | 找不到 Paytable/Rules 入口 | 先点游戏内左侧 `MenuIcon`（user-profile），再点底部 `#user-profile-paytable-button` / `#user-profile-rules-button`；它们不是底部工具栏的 turbo/spin 按钮 |
 | 点击历史记录没反应/点到空白 | 不要点 `.history.regular` 整个列表容器；点记录行 `.g1hudylv`（含箭头）或先用 DOM rect 定位 |
 | 测试窗口被脚本自动关闭、或又出现 127 端口 | 改用单个 headed route 窗口 + 文件命令/人工操作，保留窗口；禁止增加用户未要求的 HTTP 控制端口 |
| 启动页先显示 GO，随后闪出原版黑色 PG | 启动覆盖层撤得太早；等加载页 GO 就绪后再撤，并移除 `pre.sp9uvsf` 残留 |
| prefab 替换后报缺节点/脚本异常 | 用了旧 prefab 结构；保留新版 prefab，只合并旧 frame 几何 |
| 拍了图但页面卡死/截图超时 | 可能走了未验证的本地静态/testOnline 路径；回到 route 拦截验证路径 |
 | 新旧 atlas 帧名不同 | 同名合并无效；保留新版或建立显式映射表 |
 | 游戏画面出现原版没有的脏图/旋转碎片 | 检查 prefab frame 合并是否漏掉 `rotated` 缺省 false；旧/新 frame 几何 diff 必须为 0，如 `info_bar_shadow`、cannon 帧残留 `rotated: 1` |
 | 改完资源仍显示旧旋转/旧图 | 先清 CacheStorage/新 profile 复测，避免 `FCGame/84` 等缓存命中旧资源 |
| 旧图尺寸与原帧不一致 | 不能硬换；先看图片尺寸，比较新旧帧 rect，必要时重新制作贴图 |

## 案例参考

`references/elec84-reskin-case.md` 记录了 84（Queen of Bounty）从新版 PG 皮肤改为 static elec 84 暖金 GO 皮肤的完整案例：哪些贴图能按 UUID 换、哪些必须保留新版 `75e507a6`、如何定位 HUD 盾牌 `shield_grey`、如何复用原版 GoGame loader 生成启动页/加载页 GO 点阵与动画、如何正确屏蔽列表失败弹窗（移除 `.show`，而非只隐藏）、如何补 `l=en` 线上缺失资源，以及如何用单窗口 route 控制服务刷新验证本地 `tmpTest` 内容。
