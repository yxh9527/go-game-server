// 停在 P4 函数体第一句，直接读真实入参 / pos / 索引映射，并与同一请求的 wire 对比。
//
// 前一轮（pw-p4-verify）停在调用方帧，能拿到 P4/h0 但拿不到 P4 的入参；
// 这一轮按 scriptId+列号精确下断（列号 = 源文件字节偏移，因为整份 chunk 只有一行），
// 断在 shared/b4d9192613/321ac46ae6.1a76f.js 偏移 259340 的 function P4 入口。
//
// 用法: node doc135/script/pw-p4-inner-135.cjs
// 输出: doc135/script/encode-inner-out.json
const fs = require('fs');
const path = require('path');
const PW = '/Users/walliniliu/.nvm/versions/node/v24.15.0/lib/node_modules/@playwright/cli/node_modules/playwright';
const { chromium } = require(PW);

const BASE =
  'http://127.0.0.1:11042/135/index.html?l=zh&ot=facc6954c1a3e66f727e9a3519673bb3&ops=ca6c797d315e50eeb5c2f9eafc4471ae' +
  '&btt=1&or=%2F%2F127.0.0.1%3A11042&gdid=2196&ogid=135&gid=135&tid=2549511&uid=21310800&vv=45e883' +
  '&vh=verify.pgsoft3.com&__hv=1fa7314e&pop=0' +
  '&merchant=kbEIUVeRNfEXiZJKn3vNqTIp9hD7wMI5kIdO1d%2BQ%2F%2FhlQLB3CYaC4QI6v6wqFj01&loadingStyle=go&testOnline=1';

const CRYPTO_LEN = 661903;
const P4_COL = 423461; // 调用 P4 那一句：P4(z2C[1][x72(2078)](), X6g[9])

const OUT = path.join(__dirname, 'p4-inner-out.json');

(async () => {
  const result = { pauses: [], evals: {}, notes: [], wire: [] };
  const save = () => fs.writeFileSync(OUT, JSON.stringify(result, null, 1));

  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  page.on('pageerror', () => {});

  const cdp = await page.context().newCDPSession(page);
  const scripts = [];
  cdp.on('Debugger.scriptParsed', (e) => { if (e.length) scripts.push({ id: e.scriptId, len: e.length, url: e.url }); });

  // 记录 XHR 实际发出的 body，用于和 P4 入参/返回值对照
  await page.addInitScript(() => {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    window.__WIRE = [];
    XMLHttpRequest.prototype.open = function (m, u) { this.__u = u; return origOpen.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      try {
        if (body && /Spin|GameInfo/.test(this.__u || '') ) {
          const u8 = body instanceof Uint8Array ? body : new Uint8Array(body.buffer || body);
          window.__WIRE.push({
            url: this.__u,
            len: u8.length,
            hex: Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join(''),
          });
        }
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  });

  await cdp.send('Debugger.enable');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(16000);

  const target = scripts.filter((s) => s.len === CRYPTO_LEN).pop();
  result.target = target || null;
  if (!target) throw new Error('crypto chunk not found');

  await cdp.send('Debugger.setBreakpoint', {
    location: { scriptId: target.id, lineNumber: 0, columnNumber: P4_COL },
  });

  let pausedResolve;
  let paused = new Promise((r) => { pausedResolve = r; });
  cdp.on('Debugger.paused', (e) => { if (pausedResolve) { const f = pausedResolve; pausedResolve = null; f(e); } });

  const btn = await page.evaluate(() => {
    const el = document.querySelector('#__startedButton');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  });
  result.notes.push('startedButton=' + JSON.stringify(btn));
  if (btn) { await page.mouse.move(btn.x, btn.y); await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); }
  await page.waitForTimeout(25000);

  const stop = await page.evaluate(() => {
    const el = document.querySelector('canvas');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height * 0.85) };
  });
  result.notes.push('spinAt=' + JSON.stringify(stop));
  if (stop) { await page.mouse.move(stop.x, stop.y); await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); }

  const ev = await Promise.race([paused, new Promise((r) => setTimeout(() => r(null), 30000))]);
  result.notes.push('paused=' + !!ev);

  const evaluate = async (expr) => {
    try {
      const r = await cdp.send('Debugger.evaluateOnCallFrame', {
        callFrameId: ev.callFrames[0].callFrameId, expression: expr, returnByValue: true, silent: true,
      });
      return r.result && r.result.value !== undefined ? r.result.value : (r.result && r.result.description) || null;
    } catch (e) { return 'ERR ' + e.message; }
  };

  if (ev) {
    result.pauses.push({ fn: ev.callFrames[0].functionName, col: ev.callFrames[0].location.columnNumber, n: ev.callFrames.length });
    // 停在 `P4(z2C[1][x72(2078)](), X6g[9])` 这一句：能同时读到 encode 的输入与输出
    result.evals.convName = await evaluate('String(Y$d.x72(2078))');
    result.evals.argType = await evaluate('typeof z2C[1] + "/" + (z2C[1] && z2C[1].constructor && z2C[1].constructor.name)');
    result.evals.argKeys = await evaluate('(function(){try{return JSON.stringify(Object.keys(z2C[1]).slice(0,12))}catch(e){return "ERR"+e.message}})()');
    result.evals.argLen = await evaluate('(function(){try{return z2C[1].length}catch(e){return "ERR"}})()');
    result.evals.convHex = await evaluate(
      "(function(){var v=z2C[1][Y$d.x72(2078)]();var a=Array.from(v);return a.map(function(b){return ('0'+b.toString(16)).slice(-2)}).join('')})()"
    );
    result.evals.convType = await evaluate('(function(){var v=z2C[1][Y$d.x72(2078)]();return Object.prototype.toString.call(v)+"/"+(v&&v.length)})()');
    result.evals.marker = await evaluate('X6g[9]');
    result.evals.argRoundTrip = await evaluate(
      "(function(){try{var b=z2C[1][Y$d.x72(2078)]();return JSON.stringify({len:b.length, head:Array.from(b.slice(0,16))})}catch(e){return 'ERR '+e.message}})()"
    );
    result.evals.callers = ev.callFrames.slice(0, 5).map((f) => ({ fn: f.functionName, col: f.location.columnNumber, id: f.location.scriptId }));
  }
  save();

  try { await cdp.send('Debugger.resume'); } catch (e) {}
  try { await cdp.send('Debugger.disable'); } catch (e) {}
  await page.waitForTimeout(6000);
  try { result.wire = await page.evaluate(() => window.__WIRE || []); } catch (e) {}
  save();

  try { await browser.close(); } catch (e) {}
  console.log('pauses', result.pauses.length, 'srcLen', result.evals.srcLen, 'marker', result.evals.marker, 'pos', result.evals.pos);
  console.log('wire', (result.wire || []).map((w) => w.len));
  console.log('wrote', OUT);
})();
