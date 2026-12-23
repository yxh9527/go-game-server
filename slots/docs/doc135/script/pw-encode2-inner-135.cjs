// 停在 P4 函数体第一句，直接读真实入参 / pos / 索引映射，并与同一请求的 wire 对比。
//
// 前一轮（pw-p4-verify）停在调用方帧，能拿到 P4/h0 但拿不到 P4 的入参；
// 这一轮按 scriptId+列号精确下断（列号 = 源文件字节偏移，因为整份 chunk 只有一行），
// 断在 shared/b4d9192613/321ac46ae6.1a76f.js 偏移 259340 的 function P4 入口。
//
// 用法: node doc135/script/pw-p4-inner-135.cjs
// 输出: doc135/script/encode2-inner-out.json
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
const P4_COL = 259927; // P4 里 `dst[Y$d.K7r(i,1)] = src[i]` 那一句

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

  let btn = null;
  try {
    btn = await page.evaluate(() => {
      const el = document.querySelector('#__startedButton');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
    });
  } catch (e) { result.notes.push('btnEvalErr=' + String(e).slice(0, 120)); }
  result.notes.push('startedButton=' + JSON.stringify(btn));
  if (btn) { await page.mouse.move(btn.x, btn.y); await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); }
  await page.waitForTimeout(25000);

  let stop = null;
  try {
    stop = await page.evaluate(() => {
      const el = document.querySelector('canvas');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height * 0.85) };
    });
  } catch (e) { result.notes.push('stopEvalErr=' + String(e).slice(0, 120)); }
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
    // 停在 P4 第二层循环的写语句上：此时闭包状态已初始化，能读到真实的 pos / marker / 映射 / dst
    result.evals.pos = await evaluate('P7n[0][1]');
    result.evals.marker = await evaluate('P7n[0][2]');
    result.evals.i = await evaluate('P7n[9]');
    result.evals.srcLen = await evaluate('P7n[0][0].length');
    result.evals.srcHex = await evaluate(
      "(function(){var a=Array.from(P7n[0][0]);return a.map(function(b){return ('0'+b.toString(16)).slice(-2)}).join('')})()"
    );
    result.evals.k7rAtI = await evaluate('Y$d.K7r(P7n[9],1)');
    result.evals.k7rMap = await evaluate(
      '(function(){var o=[];for(var i=0;i<P7n[0][0].length;i++){try{o.push(Y$d.K7r(i,1))}catch(e){o.push(String(e).slice(0,30))}}return o})()'
    );
    result.evals.dstHex = await evaluate(
      "(function(){var a=Array.from(P7n[5]);return a.map(function(b){return ('0'+b.toString(16)).slice(-2)}).join('')})()"
    );
    result.evals.dstLen = await evaluate('P7n[5].length');
    // 同一请求的调用方帧（frame1，col 423461）：读 encode 输入（protobuf）
    try {
      const caller = ev.callFrames[1];
      if (caller) {
        const r = await cdp.send('Debugger.evaluateOnCallFrame', {
          callFrameId: caller.callFrameId,
          expression: "(function(){try{var v=z2C[1][Y$d.x72(2078)]();var a=Array.from(v);return a.map(function(b){return ('0'+b.toString(16)).slice(-2)}).join('')}catch(e){return 'ERR '+e.message}})()",
          returnByValue: true, silent: true,
        });
        result.evals.protoHex = r.result && r.result.value;
        const r2 = await cdp.send('Debugger.evaluateOnCallFrame', {
          callFrameId: caller.callFrameId,
          expression: 'JSON.stringify({t:Object.prototype.toString.call(z2C[1]), n:(z2C[1]&&z2C[1].length)||null})',
          returnByValue: true, silent: true,
        });
        result.evals.protoShape = r2.result && r2.result.value;
      }
    } catch (e) { result.evals.protoErr = String(e).slice(0, 200); }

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
