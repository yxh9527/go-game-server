# Case Study: elec 84 (Queen of Bounty) 暖金 GO 皮肤

本案例来自 `tmpTest/84`：把新下载的 `m.eajzzxhro.com/84` 资源改成 `static/client/elec/84` 的暖金视觉，并把可见 PG 品牌替换为 GO。

## 资源分工

- 旧配置/旧资源：`tmpTest/ref-elec84/staticskg1.buzhaoji.top/84/assets/resources`
- 旧入口/旧 shell：`static/client/elec/shared`、`downloads/84/files/staticskg1.buzhaoji.top/84`、`tmpTest/ref-elec84/...`
- 新包：`tmpTest/84/files/static.eajzzxhro.com`
- 入口：`tmpTest/84/entry/index.html`
- 备份：`tmpTest/84/backup_original/<相对路径>`
- 复现脚本：`tmpTest/scripts/apply_elec84_skin.py`

## 实际操作要点

1. **native 按 UUID 配对**
   - 旧/新版本文件 hash 不同（如 `.31b09.png` / `.c925c.png`），但 UUID 相同。
   - 比较同 UUID 图片尺寸后，只对布局兼容的贴图做字节替换。
   - 本案例中尺寸不同的关键贴图：
     - `75e507a6-3bc5-4aa1-89ff-8fc31c86ef0c`：旧 `837x256`，新 `940x608`。**保留新版**，否则 HUD 贴图错位/消失。
     - `dc740429-bcd9-41de-9f6e-26f24a8fee0e`：旧 `1993x1785`，新 `1711x2041`；需要合并旧 prefab 帧坐标后再用旧图。
     - `2aabe653-...`：尺寸只差 7px，需确认相关帧后使用旧图。

2. **prefab/import 合并帧而不是整包替换**
   - 保留新版 prefab 节点结构，按 frame name 合并旧 frame 的 `rect`、`offset`、`rotated`、`originalSize`、`capInsets`。
   - 新旧 packed key 不同时，按逻辑路径/UUID/frame name 聚合处理。
   - 新版 `setting_info_footer_controller` 等 prefab 的新节点必须保留，否则新版代码访问节点会报错。
   - **rotated 缺省 bug**：旧 JSON 未旋转帧不写 `rotated` 键，新 JSON 写了 `rotated: 1`；合并必须比较 `ref.get("rotated", 0)` 并在旧值 false 时删除新 `rotated`。本案例修复了 3 个文件：`06a49b6ef.6c2c3.json`（`info_bar_shadow`）、`080d06464.2ff89.json`（4 个 cannon 帧）、`0a87d6b76.208a2.json`（`bw_canon`/`bw_goldcanon`）。修复前 `info_bar_shadow` 显示旋转脏碎片；修复后清理 CacheStorage（`FCGame/84` 等）并重载，运行时 `_rotated:false`，old/new frame 几何 diff 为 0。

3. **HUD PG 盾牌的真实来源**
   - 误改 `7d383d05-...` 的 12 帧 `shield_pg_white_colour_*` 后，画面中心仍显示 PG。
   - 通过场景遍历确认节点 `pg_logo_white` 实际使用：
     - texture `75e507a6-...` 的帧 `shield_grey`
     - frame rect `[1, 545, 62, 68]`，`rotated: 1`
   - 修改方法：
     - 从新版 `75e` 取出 `(1, 545, 63, 613)`，`rotate(90, expand=True)` 变正；
     - 清掉旧 `PG` 区域，画 5x7 点阵 `GO`，灰色 `(148, 148, 153)`；
     - `rotate(-90, expand=True)` 放回原存储方向，保留 `rotated: 1` 和原 rect。
   - 同样把 `7d383d05` 的 12 个动画 `shield_pg_white_colour_*` 帧的字母替换成 GO，保持其他帧结构。

4. **启动页/加载页 GO 品牌：复用原版 GoGame loader**
   - 新 shell 加载页的 logo 是 JS 动态生成的 SVG（`#svg-logo`），不是 `main_res.png`；真正要复用的是旧 `static/client/elec/84/index.html` 里的 GoGame 老加载器，而不是自己重写 logo。
   - 需要复制到本地并注入的原版文件：
     - `entry` 注入：
       - `common/i1uo4u1w.css`（浅色背景 + 原版 layout）
       - `common/i1uo4u1w-has.js`
       - `common/fluorescent-progress.js`
       - `common/common.js`
       - `common/multi-platform/multi-dock.js`
       - `common/go_brand_loader.js`（从老页面抽出的 loader，约 41KB）
       - `common/loading_bg.png`
     - 入口 head 增加：
       ```html
       <link rel="stylesheet" href="/common/i1uo4u1w.css">
       <style>
       .i12x2bay{background:linear-gradient(180deg,#FCFEFF 0%,#F2F9FC 55%,#EBF0FB 100%)}
       html,body{background:#f2f9fc}
       </style>
       ```
     - 入口 body 在 `#main-script` 前插入上述旧 common 脚本和 `go_brand_loader.js`。
   - 原版 `go_brand_loader.js` 的行为（不要自己重做）：
     - 识别 `#svg-logo-container` / `svg#svg-logo` / `viewBox="0 0 62 28"` 等节点；
     - 把 PG 的 SVG path 改成多色 `GO` 点阵路径（`#2d43f7`、`#00d4b4`、`#f2cb04` 等）；
     - 生成“玩 出 精 彩   赢 得 可 能”以及 `pre.sp9uvsf` 对应文案；
     - 通过 `MutationObserver` + 200ms 定时器持续重写，适配动态生成的 shell DOM。
   - **不要做**：
     - 不要再用 `#svg-logo.innerHTML = '<img src="/shared/go_dipai_logo.png">'` 覆盖原版 loader；它会把原版多色点阵/文案替换成静态图，并造成“不会动、颜色不对、有光晕”。
     - 不要给 logo 叠 `filter: hue-rotate(...) drop-shadow(...)` 自定义滤镜；确实需要原版之外的效果前，先从原版 loader/shell 源码确认真实实现。
   - 启动过渡覆盖层必须等加载页 GO/logo 就绪后再撤，避免 GO 后被原版黑色启动画面盖一次；同时清掉原版 `pre.sp9uvsf` 残留文案。
   - 老 `common/multi-dock.js` 在新 shell 会报“游戏列表加载失败请重试”；在 `go_brand_patch.js` 里只做弹窗屏蔽：
     ```css
     #zsg-md-listfail, #zsg-md-listfail.show {
       display: none !important;
       visibility: hidden !important;
       pointer-events: none !important;
     }
     ```
     这个 patch 不要再碰 `#svg-logo`。
   - **但只做 CSS 隐藏会把所有点击吞掉**：`multi-dock.js` 在 `window` 上用 capture 监听 `pointerdown/pointerup/pointermove/click/mousedown/mouseup/touchstart/touchend/touchmove/wheel/contextmenu`，判断条件是 `listFailPop.classList.contains('show')`。若列表失败弹窗还挂着 `.show`，即使 `display:none`，所有鼠标点击都会在 capture 阶段被 `preventDefault + stopPropagation + stopImmediatePropagation`，Cocos canvas 收不到点击；`mousemove` 不在拦截列表里，所以表现为 **hover 正常、按钮/Spin 点不动**。zh、en 都会复现。
   - 正确修复是在 `go_brand_patch.js` 中移除 `.show` 并持续清理：
     ```js
     function clearListFailShow() {
       document.querySelectorAll("#zsg-md-listfail.show").forEach(function (el) {
         el.classList.remove("show");
       });
     }
     clearListFailShow();
     document.addEventListener("DOMContentLoaded", clearListFailShow);
     new MutationObserver(clearListFailShow).observe(document.documentElement, {
       subtree: true, childList: true, attributes: true, attributeFilter: ["class"],
     });
     setInterval(clearListFailShow, 250);
     ```
     只清理 listFail，不要移除 lowBal/exit/spin/bet 真正弹窗的 `.show`。
   - 多语言切换 `l=en`：`l=zh` 导出快照不含 en 专属资源，切 en 后会 404（`84/*.json`、`shell-res/en*`、`shared/*.json/png/css`、`assets/resources/import/*`、`native/*`），表现为 cc 起不来或没有启动按钮。缺的 en 资源通过线上 `shell.fetch` 拿签名 URL 后下载写回本地对应路径即可，不需要从 `static/client/elec` 参考包补。已补的本案例文件包括 `84/e4cdde2e06.8dfc4.jpg`、`84/e0f9a677af.4d184.json`、`shared/.../*.json/png/css`、`assets/resources/import/*`、`native/*` 等。
   - 单窗口复用：`tmpTest/scripts/show_local84.mjs` 保持一个 headed Chrome 窗口，不自动关闭，也不起 `127.0.0.1` 控制端口。改用无网络文件命令：写入 `/tmp/go84.cmd`（JSON op：`open` / `reload` / `mouse` / `clickCanvas` / `clickSel` / `wait` / `eval` / `shot` / `status`），结果写 `/tmp/go84.out`，404/操作日志写 `/tmp/go84.log`；每次命令带唯一 `id`，避免文件内容相同被 watcher 忽略。只操作自己的窗口，禁止批量关闭其他会话。
   - 英文版历史详情 `C1009` 案例：进入游戏后点游戏内底部 `WIN` 金额（Cocos `win_button` / `WinAmountAction`，不是底部左下菜单）打开 Game History；记录行在 `#user-profile-history-internal-page` 里的 `.g1hudylv` 行，`.history.regular` 是整个滚动容器，不能点容器中心。
   - 复现时补到 3 个 en 专属缺失文件（从线上 `shell.fetch` 下载写回 `tmpTest/84/files/static.eajzzxhro.com/84/`）：
     - `/84/c4c69e159e.b97c9.png`
     - `/84/525e647898.cb139.json`
     - `/84/c9612d0132.f7f82.json`
     补齐前英文历史详情会报 `Loading resources failed, please try again. (Error code: C1009)`；补齐后列表和详情（Transaction/Bet/Profit/Payout 等）正常，无新 404。
   - 定位点击坐标要现算：读取 `#GameCanvas.getBoundingClientRect()` 和 Cocos 节点 `convertToWorldSpaceAR(cc.v2(0,0))` 换算；窗口尺寸变化（如 1200x830 → 1200x919 → 1200x874）时固定比例会点到别处（曾点到 A 格或空白，而不是 spin/WIN）。
   - **中文版也会缺按需资源**：zh Paytable 同样报 `C1009`，补了 3 个本地缺失文件后才正常（Rules 当时无需补）：
     - `84/ea2bb240bd.36fb7.json`
     - `84/1ed1c92f5f.1ed77.css`
     - `84/414f8fd00f.b805f.png`
     补完后同一 zh 窗口点击重试：Paytable 显示 `符号赔付值...`；Rules 显示 `游戏规则 / 赏金女王...` 正文，无 C1009。注意 zh 和 en 必须分别点历史/ Paytable / Rules 验收，不能拿 en 的结果推断 zh。
   - 英文版 Paytable / Rules 也缺 en 专属资源并报 `C1009`；入口是在游戏内点左侧 `MenuIcon`（world≈(60,377)，打开 `#user-profile`），再点 `#user-profile-paytable-button` / `#user-profile-rules-button`。每点 Retry 会继续暴露下一批缺失，需循环补：
     - Paytable：`shared/75d1870451/e598cdfee2.12050.json`、`d74af45579.3fd6a.css`、`bf25dfd942.258a1.png`；`84/32d422b381.2e824.json`、`527fcb3157.8574d.json`、`7e560f7c1e.4239d.css`、`96361ae25b.3cae6.css`、`ac1a02d580.9dc82.css`、`eba0f81524.e5b16.css`、`4589e312ae.e5493.png`、`7ca49cc7af.714e2.png`、`c5138d09d1.9d792.png`、`ddcba90802.fad15.png`。
     - Rules：`84/4b56f63c98.8c273.json`、`dce2bb9c3f.f768f.css`、`1d930b19fa.52fe8.png`。
     - 补齐后用同一窗口 Retry 验证：Paytable 出现 `Symbol Payout Values...`，Rules 出现 `Queen Of Bounty ...` 规则正文，`hasC1009=false`，无新 404。

5. **验证方式：Playwright route 拦截（不要默认靠 localhost 静态端口）**
   - `verify_local84.mjs` 做：
     - `m.eajzzxhro.com/84/index.html` → `tmpTest/84/entry/index.html` + 注入品牌脚本；
     - `static.eajzzxhro.com/**` → `tmpTest/84/files/static.eajzzxhro.com/**`；
     - `api.*` → `https://api.eajzzxhro.com`；
     - 检测 `#__startedButton`，点击后等待 18s 截图。
   - 验证成功的判据：
     - 加载页显示 `GO DIPAI GAME`；
     - 游戏画面背景/符号为旧版暖金色；
     - HUD 中间盾牌显示 `GO`；
     - 控制台检查 `cc.ENGINE_VERSION`、`start:true`、`shot-game`。
   - 需要 headed 展示时追加 `--show`：完成截图后保持进程和浏览器打开，仅操作自己的浏览器窗口。

## 踩坑记录

- 启动页曾自己重做成“旧加载器只接 JS/CSS + 自定义 7 帧动画”，结果背景纯黑、动画间隔不对；必须把老 `index.html` 的 `.i12x2bay` 浅色渐变/`loading_bg.png` 一起带上，并直接用原版 loader 代码。 
- 后来又用 `go_dipai_logo.png` 覆盖 `#svg-logo` 并加 `hue-rotate/drop-shadow`，导致用户看到静态、光晕、颜色不对；最终删除自定义覆盖，只保留原版 `go_brand_loader.js` 生成的多色 GO SVG。
- `serve_local84.mjs` 的 `testOnline=1` + devPatch 路径曾出现 `TypeError: Cannot read properties of null (reading 'style')`，随后 Playwright `eval` / `screenshot` 超时；这不是已验证的展示路径，不要拿给用户当作最终效果。
- 本地资源改动后必须确认实际被加载的文件/帧；仅看文件名修改成功不代表界面生效。
- 英文版按钮全点不动、zh 同样，但 hover 正常：不是 Cocos 按钮坏，是 `#zsg-md-listfail.show` 让 `multi-dock.js` 的 window capture 监听吞掉点击；只 CSS 隐藏无效，必须移除 `.show`。 
- 不要在测试脚本结束后自动 `browser.close()` 关掉用户正在看的窗口；测试失败/超时也可能让窗口消失。保持单窗口常驻，用文件命令驱动或让用户操作，禁止再开临时 Chrome/127 端口。
- 英文版进入游戏后历史列表正常但点详情 `C1009`：不是 API/逻辑问题，是 zh 快照没有 en 专属 history 资源；按 route 404 补 `c4c69e159e.b97c9.png`、`525e647898.cb139.json`、`c9612d0132.f7f82.json` 即可。
- 英文版 Paytable/Rules 也会因 en 专属 json/css/png 缺失报 `C1009`；一次 Retry 只补当前暴露的一层，需循环补到 `hasC1009=false`。
- 中文版 Paytable 也曾缺 `ea2bb240bd.36fb7.json`、`1ed1c92f5f.1ed77.css`、`414f8fd00f.b805f.png`；zh/en 都要各自验收，不能假设 zh 快照完整。
- 不要批量 `pkill` 或关闭所有浏览器；其他会话可能是用户挂机页面。只控制自己启动的单个预览窗口，改完刷新而非反复开关 Chrome。
