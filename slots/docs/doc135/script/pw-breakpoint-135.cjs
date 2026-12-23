// CDP 断点版：停在 pt.slice() 那一句，导出调用帧 / 作用域变量 / 该处源码。
//
// 为什么不用 `playwright-cli run-code`：页面被暂停时，run-code 的返回值拿不回来（实测两次跑满 200 s
// 无输出，还把浏览器留在暂停态，后续所有 run-code 都空转）。独立 node 脚本可以边暂停边写文件。
//
// 用法：node doc135/script/pw-breakpoint-135.cjs
// 输出：doc135/script/breakpoint-out.json，同时打印摘要
//
// 三个防呆（都踩过）：
//   1. 断点等启动阶段（GameInfo/Get 也走这段）跑完再下，否则登录被停住。
//   2. 非本断点的暂停（反调试的 debugger 语句）立刻 resume，不阻塞。
//   3. 全程 120 s 硬超时，到点先 resume 再关浏览器，保证会话不会留在暂停态。
const fs = require('fs');
const path = require('path');
const PW =
  '/Users/walliniliu/.nvm/versions/node/v24.15.0/lib/node_modules/@playwright/cli/node_modules/playwright';
const { chromium } = require(PW);

const OUT = path.join(__dirname, 'breakpoint-out.json');
const BASE =
  'http://127.0.0.1:11042/135/index.html?l=zh&ot=facc6954c1a3e66f727e9a3519673bb3&ops=ca6c797d315e50eeb5c2f9eafc4471ae' +
  '&btt=1&or=%2F%2F127.0.0.1%3A11042&gdid=2196&ogid=135&gid=135&tid=2549511&uid=21310800&vv=45e883' +
  '&vh=verify.pgsoft3.com&__hv=1fa7314e&pop=0' +
  '&merchant=kbEIUVeRNfEXiZJKn3vNqTIp9hD7wMI5kIdO1d%2BQ%2F%2FhlQLB3CYaC4QI6v6wqFj01&loadingStyle=go&testOnline=1';

const result = { at: new Date().toISOString(), pauses: [], frames: [], vars: [], src: null, notes: [] };

const save = () => fs.writeFileSync(OUT, JSON.stringify(result, null, 1));

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.accept().catch(() => {}));

  let cdp = null;
  let done = false;
  const hardStop = setTimeout(async () => {
    if (done) return;
    done = true;
    result.notes.push('hard timeout');
    try { if (cdp) await cdp.send('Debugger.resume'); } catch (e) {}
    try { await browser.close(); } catch (e) {}
    save();
    console.log('TIMEOUT, wrote', OUT);
  }, 120000);

  try {
    await page.evaluate(async () => {
      for (const k of await caches.keys()) await caches.delete(k);
    }).catch(() => {});
    await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(16000);

    const click = async (x, y) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.waitForTimeout(90);
      await page.mouse.up();
    };
    const btn = await page.evaluate(() => {
      const el = document.querySelector('#__startedButton');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
    });
    result.notes.push('startedButton=' + !!btn);
    if (btn) {
      await click(btn.x, btn.y);
      await page.waitForTimeout(15000);
    }
    const sp = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      if (!c) return null;
      const b = c.getBoundingClientRect();
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height - 72) };
    });
    result.notes.push('spinAt=' + JSON.stringify(sp));

    // 启动完成后再挂 Debugger
    cdp = await page.context().newCDPSession(page);
    let wantId = null;
    let resolvePause;
    const pausedPromise = new Promise((r) => (resolvePause = r));

    cdp.on('Debugger.paused', async (ev) => {
      const hit = (ev.hitBreakpoints || []).slice();
      result.pauses.push({ reason: ev.reason, hit, frames: (ev.callFrames || []).length });
      save();
      if (!hit.length) {
        // 反调试的 debugger 语句之类，直接放行
        try { await cdp.send('Debugger.resume'); } catch (e) {}
        return;
      }
      wantId = ev.callFrames[0].location.scriptId;
      const cf = ev.callFrames[0];
      result.frames = (ev.callFrames || []).slice(0, 8).map((f) => ({
        fn: f.functionName,
        url: String(f.url || '').slice(-18),
        line: f.location && f.location.lineNumber,
        col: f.location && f.location.columnNumber,
        scriptId: f.location && f.location.scriptId,
      }));
      try {
        const src = await cdp.send('Debugger.getScriptSource', { scriptId: cf.location.scriptId });
        const s = src.scriptSource || '';
        result.srcLen = s.length;
        result.src = s.slice(423100, 423950);
      } catch (e) {
        result.srcErr = String(e).slice(0, 120);
      }
      for (const sc of cf.scopeChain || []) {
        if (!sc.object || !sc.object.objectId) continue;
        if (!/^(local|closure|block)$/.test(sc.type)) continue;
        try {
          const pr = await cdp.send('Runtime.getProperties', { objectId: sc.object.objectId, ownProperties: true });
          for (const p of pr.result || []) {
            const v = p.value || {};
            if (v.type === 'string') result.vars.push({ scope: sc.type, name: p.name, t: 'str', v: String(v.value).slice(0, 160) });
            else if (v.type === 'number') result.vars.push({ scope: sc.type, name: p.name, t: 'num', v: v.value });
            else if (v.type === 'object')
              result.vars.push({ scope: sc.type, name: p.name, t: v.className || 'obj', v: String(v.description || '').slice(0, 160) });
          }
        } catch (e) {}
      }
      save();
      try { await cdp.send('Debugger.resume'); } catch (e) {}
      resolvePause(true);
    });

    await cdp.send('Debugger.enable');
    const bp = await cdp.send('Debugger.setBreakpointByUrl', {
      lineNumber: 0,
      columnNumber: 423486,
      urlRegex: '^blob:',
    });
    result.breakpoint = bp;

    if (sp) await click(sp.x, sp.y);
    await Promise.race([pausedPromise, page.waitForTimeout(20000)]);
    await page.waitForTimeout(1000);
  } catch (e) {
    result.notes.push('ERR ' + String(e).slice(0, 200));
  }

  clearTimeout(hardStop);
  try { if (cdp) await cdp.send('Debugger.disable'); } catch (e) {}
  try { await browser.close(); } catch (e) {}
  save();
  console.log(JSON.stringify({ pauses: result.pauses.length, vars: result.vars.length, src: !!result.src, notes: result.notes }));
  console.log('wrote', OUT);
})();
