// 135 crypto daemon: 启动一次浏览器 + spin 一次 + 把闭包里的函数挂到 window，之后常驻，
// 通过本地 HTTP 在页面上下文里求值，不再重启、不再点转盘。
//
//   node doc135/script/pw135d.cjs           # 常驻，监听 127.0.0.1:17999
//   curl -s 'http://127.0.0.1:17999/ping'
//   curl -s 'http://127.0.0.1:17999/eval' --data-binary '1+1'            # 返回 {ok,value}
//   curl -s 'http://127.0.0.1:17999/eval' --data-binary 'window.__P4.length'
//   curl -s 'http://127.0.0.1:17999/stash'                                # 重新挂一次(需要再停一次)
//
// 挂到 window 的句柄: __P4 / __f6 / __Y$d / __API(若找到导出表) / __wire(最近一次 wire)
const fs = require('fs');
const path = require('path');
const http = require('http');
const PW = '/Users/walliniliu/.nvm/versions/node/v24.15.0/lib/node_modules/@playwright/cli/node_modules/playwright';
const { chromium } = require(PW);

const BASE =
  'http://127.0.0.1:11042/135/index.html?l=zh&ot=facc6954c1a3e66f727e9a3519673bb3&ops=ca6c797d315e50eeb5c2f9eafc4471ae' +
  '&btt=1&or=%2F%2F127.0.0.1%3A11042&gdid=2196&ogid=135&gid=135&tid=2549511&uid=21310800&vv=45e883' +
  '&vh=verify.pgsoft3.com&__hv=1fa7314e&pop=0' +
  '&merchant=kbEIUVeRNfEXiZJKn3vNqTIp9hD7wMI5kIdO1d%2BQ%2F%2FhlQLB3CYaC4QI6v6wqFj01&loadingStyle=go&testOnline=1';

const CRYPTO_LEN = 661903;
const COL_CALL = 423461;
const PORT = 17999;
const LOG = path.join(__dirname, 'pw135d.log');

const log = (...a) => {
  const line = new Date().toISOString().slice(11, 19) + ' ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  fs.appendFileSync(LOG, line + '\n');
  console.log(line);
};

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--disable-backgrounding-occluded-windows'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  page.on('pageerror', () => {});

  // XHR 记录器：留存最近一次 game-api 请求/响应，供离线回归
  await page.addInitScript(() => {
    const b64 = (u8) => {
      let s = '';
      const CH = 0x8000;
      for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
      return btoa(s);
    };
    const cap = { recs: [] };
    window.__cap = cap;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      const rec = { url: String(this.__url || ''), t: Date.now(), hdrs: {} };
      try {
        if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
          const u8 = body instanceof Uint8Array ? body : new Uint8Array(body);
          rec.req = { len: u8.length, b64: b64(u8) };
        } else if (typeof body === 'string') rec.req = { str: body.slice(0, 4000) };
      } catch (e) { rec.reqErr = String(e); }
      const self = this;
      self.addEventListener('load', () => {
        try {
          rec.status = self.status;
          rec.respType = self.responseType;
          const r = self.response;
          if (r instanceof ArrayBuffer) rec.resp = { len: r.byteLength, b64: b64(new Uint8Array(r)) };
          else if (typeof r === 'string') rec.resp = { str: r.slice(0, 4000) };
        } catch (e) { rec.respErr = String(e); }
        cap.recs.push(rec);
        if (cap.recs.length > 40) cap.recs.shift();
      });
      return origSend.apply(this, arguments);
    };
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u) { this.__url = u; return origOpen.apply(this, arguments); };
  });

  const cdp = await page.context().newCDPSession(page);
  const scripts = [];
  cdp.on('Debugger.scriptParsed', (e) => { if (e.length) scripts.push({ id: e.scriptId, len: e.length }); });

  log('goto');
  await cdp.send('Debugger.enable');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(16000);

  const click = async (p) => { await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); };

  const tryStart = async () => {
    const b = await page.evaluate(() => {
      const el = document.querySelector('#__startedButton');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }).catch(() => null);
    if (b) { log('click start', b); await click(b); }
    return !!b;
  };

  const stash = async () => {
    const target = scripts.filter((x) => x.len === CRYPTO_LEN).pop();
    log('scripts', String(scripts.length), 'candidates', JSON.stringify(scripts.filter((x) => x.len >= 600000)));
    const bp = await cdp.send('Debugger.setBreakpoint', { location: { scriptId: target.id, lineNumber: 0, columnNumber: COL_CALL } });
    log('bp', JSON.stringify({ id: bp.breakpointId, at: bp.actualLocation }));
    let fire = null;
    const paused = new Promise((r) => { fire = r; });
    const onPause = (e) => { if (fire) { const f = fire; fire = null; f(e); } };
    cdp.on('Debugger.paused', onPause);
    // 触发一次请求
    for (let i = 0; i < 2; i++) {
      const c = await page.evaluate(() => {
        const cv = document.querySelector('canvas');
        if (!cv) return null;
        const r = cv.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height * 0.85) };
      }).catch(() => null);
      if (c) { log('click canvas', c); await click(c); }
      const ev = await Promise.race([paused, new Promise((r) => setTimeout(() => r(null), 14000))]);
      if (!ev) continue;
      const frame = ev.callFrames[0].callFrameId;
      const evl = async (expr) => {
        const r = await cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: frame, expression: expr, returnByValue: true, silent: true });
        return r.result && (r.result.value !== undefined ? r.result.value : r.result.description);
      };
      const scopes = await evl(`JSON.stringify({
        p4: typeof P4, f6: typeof f6, s5: typeof s5, y3: typeof y3, o3: typeof O3,
        k7r: typeof K7r, h0: typeof h0, w2: typeof W2
      })`);
      log('scopes', scopes);
      const r = await evl(`(function(){
        window.__P4 = (typeof P4 === 'function') ? P4 : null;
        window.__f6 = (typeof f6 === 'function') ? f6 : null;
        window.__Y$d = Y$d;
        try { window.__q5i = q5i; } catch (e) {}
        try { window.__g1C1J9zg = g1C1J9zg; } catch (e) {}
        try { window.__h0s = (typeof h0 === 'function') ? h0 : null; } catch (e) {}
        // 递归两层的表里找 shuffle/postRequest
        var found = null, tag = null;
        var seen = new Set();
        function scan(obj, d, nm) {
          if (found || !obj || d > 2 || typeof obj !== 'object') return;
          if (seen.has(obj)) return; seen.add(obj);
          var ks; try { ks = Object.keys(obj); } catch (e) { return; }
          if (ks.indexOf('shuffle') >= 0 && ks.indexOf('postRequest') >= 0) { found = obj; tag = nm; return; }
          for (var i = 0; i < ks.length; i++) {
            var v; try { v = obj[ks[i]]; } catch (e) { continue; }
            if (v && typeof v === 'object') scan(v, d + 1, nm + '.' + ks[i]);
          }
        }
        try { scan(W2, 0, 'W2'); } catch (e) {}
        if (found) window.__API = found;
        try { cdpDone = true; } catch (e) {}
        return JSON.stringify({ api: !!found, tag: tag, q5i: typeof window.__q5i,
          q5iLen: window.__q5i ? window.__q5i.length : -1,
          m836: (function(){ try { return Y$d.x72(836); } catch (e) { return 'E'; } })(),
          m1597: (function(){ try { return Y$d.x72(1597); } catch (e) { return 'E'; } })(),
          m2396: (function(){ try { return Y$d.x72(2396); } catch (e) { return 'E'; } })() });
      })()`);
      log('stash', r);
      try { await cdp.send('Debugger.removeBreakpoint', { breakpointId: bp.breakpointId }); } catch (e) {}
      try { await cdp.send('Debugger.resume'); } catch (e) {}
      cdp.off('Debugger.paused', onPause);
      try { await cdp.send('Debugger.disable'); } catch (e) {}
      await page.waitForTimeout(1500);
      return true;
    }
    try { await cdp.send('Debugger.removeBreakpoint', { breakpointId: bp.breakpointId }); } catch (e) {}
    try { await cdp.send('Debugger.disable'); } catch (e) {}
    return false;
  };

  await tryStart();
  await page.waitForTimeout(22000);
  const ok = await stash();
  log('stashDone=' + ok, 'api=' + (await page.evaluate(() => (window.__API ? Object.keys(window.__API).join(',') : 'none')).catch(() => 'err')));

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        if (u.pathname === '/ping') {
          const st = await page.evaluate(() => ({
            href: location.href.slice(0, 60),
            p4: typeof window.__P4,
            f6: typeof window.__f6,
            api: window.__API ? Object.keys(window.__API) : null,
            cap: window.__cap ? window.__cap.recs.length : -1,
          }));
          res.end(JSON.stringify({ ok: true, st }));
          return;
        }
        if (u.pathname === '/stash') {
          const r = await stash();
          res.end(JSON.stringify({ ok: r }));
          return;
        }
        if (u.pathname === '/start') {
          const b = await page.evaluate(() => {
            const el = document.querySelector('#__startedButton');
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          }).catch(() => null);
          if (b) await click(b);
          res.end(JSON.stringify({ ok: !!b, at: b }));
          return;
        }
        if (u.pathname === '/click') {
          const p = JSON.parse(body || '{}');
          await click({ x: p.x, y: p.y });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (u.pathname === '/cap') {
          const d = await page.evaluate(() => JSON.stringify(window.__cap.recs));
          res.end(d);
          return;
        }
        const expr = body || u.searchParams.get('e') || '';
        const v = await page.evaluate(`(() => { try { return JSON.stringify({ok:true, value: (${expr})}); } catch (e) { return JSON.stringify({ok:false, err: String(e)}); } })()`);
        res.end(v);
      } catch (e) {
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, err: String(e) }));
      }
    });
  });
  server.listen(PORT, '127.0.0.1', () => log('LISTENING ' + PORT));
})();
