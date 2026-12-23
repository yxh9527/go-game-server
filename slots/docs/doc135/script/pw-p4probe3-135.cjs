// 同一 tick 内停在两处，把「protobuf」和「进 P4 之前的载荷」都抓下来，用来求 encode 的置换。
//
// 断点1 列 423461：`P4(z2C[1][<slice>](), X6g[9])` 的调用点，参数是 protobuf。
// 断点2 列 259927：P4 内的写回语句，参数是最终载荷（wire 去掉插入的那 1 字节）。
// 两者同一次 spin，比较即得置换映射；不需要猜，也不需要读混淆代码。
//
// 用法: node doc135/script/pw-twostop-135.cjs
// 输出: doc135/script/probe-out.json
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
const COL_CALL = 423461;
const COL_P4LOOP = 259927;
const OUT = path.join(__dirname, 'twostop-out.json');

(async () => {
  const out = { stops: [], wire: [], notes: [] };
  const save = () => fs.writeFileSync(OUT, JSON.stringify(out, null, 1));

  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  page.on('pageerror', () => {});

  const cdp = await page.context().newCDPSession(page);
  const scripts = [];
  cdp.on('Debugger.scriptParsed', (e) => { if (e.length) scripts.push({ id: e.scriptId, len: e.length }); });

  await page.addInitScript(() => {
    const o = XMLHttpRequest.prototype.open;
    const s = XMLHttpRequest.prototype.send;
    window.__WIRE = [];
    XMLHttpRequest.prototype.open = function (m, u) { this.__u = u; return o.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (b) {
      try {
        if (b && /Spin/.test(this.__u || '')) {
          const u8 = b instanceof Uint8Array ? b : new Uint8Array(b.buffer || b);
          window.__WIRE.push({ len: u8.length, hex: Array.from(u8).map((x) => x.toString(16).padStart(2, '0')).join('') });
        }
      } catch (e) {}
      return s.apply(this, arguments);
    };
  });

  await cdp.send('Debugger.enable');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(16000);

  const target = scripts.filter((x) => x.len === CRYPTO_LEN).pop();
  out.notes.push('target=' + JSON.stringify(target || null));
  if (!target) throw new Error('crypto chunk not found');

  await cdp.send('Debugger.setBreakpoint', { location: { scriptId: target.id, lineNumber: 0, columnNumber: COL_CALL } });
  await cdp.send('Debugger.setBreakpoint', { location: { scriptId: target.id, lineNumber: 0, columnNumber: COL_P4LOOP } });

  const HEX = "(function(){var a=Array.from(%s);return a.map(function(b){return ('0'+b.toString(16)).slice(-2)}).join('')})()";
  let running = true;
  const wanted = { [COL_CALL]: 1, [COL_P4LOOP]: 3 };
  const seen = { [COL_CALL]: 0, [COL_P4LOOP]: 0 };

  cdp.on('Debugger.paused', async (e) => {
    const col = e.callFrames[0].location.columnNumber;
    try {
      if (col === COL_CALL && seen[COL_CALL] < wanted[COL_CALL]) {
        seen[COL_CALL]++;
        const ev = async (expr) => {
          const r = await cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: e.callFrames[0].callFrameId, expression: expr, returnByValue: true, silent: true });
          return r.result && (r.result.value !== undefined ? r.result.value : r.result.description);
        };
        out.stops.push({
          tag: 'call', col,
          argHex: await ev(HEX.replace('%s', 'z2C[1][Y$d.x72(2078)]()')),
          argShape: await ev('Object.prototype.toString.call(z2C[1])'),
          marker: await ev('X6g[9]'),
          // 探针：喂 [0..79]，输出里 0..79 各自落在哪个下标 = P4 的真实映射
          probe: await ev('(function(){var a=new Uint8Array(80);for(var i=0;i<80;i++)a[i]=i;var o=P4(a,200);return Array.from(o).join(",")})()'),
          probe38: await ev('(function(){var a=new Uint8Array(38);for(var i=0;i<38;i++)a[i]=i;var o=P4(a,200);return Array.from(o).join(",")})()'),
          probe81: await ev('(function(){var a=new Uint8Array(81);for(var i=0;i<81;i++)a[i]=i;var o=P4(a,200);return Array.from(o).join(",")})()'),
          probe_0: await ev('(function(){var a=new Uint8Array(80);for(var i=0;i<80;i++)a[i]=i;var o=P4(a,0);return Array.from(o).join(",")})()'),
          probe2: await ev('(function(){var a=new Uint8Array(80);for(var i=0;i<80;i++)a[i]=i;var o=P4(a,200);return Array.from(o).join(",")})()'),
          probe3: await ev('(function(){var a=new Uint8Array(80);for(var i=0;i<80;i++)a[i]=i;var o=P4(a,201);return Array.from(o).join(",")})()'),
          k7rSrc: await ev('String(W2[413962].m6PxVml).slice(0,1500)'),
          k7rKeys: await ev('Object.keys(W2[413962]).join(",")'),
          k7rType: await ev('typeof W2[413962].m6PxVml'),
        });
      } else if (col === COL_P4LOOP && seen[COL_P4LOOP] < wanted[COL_P4LOOP]) {
        seen[COL_P4LOOP]++;
        const ev = async (expr) => {
          const r = await cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: e.callFrames[0].callFrameId, expression: expr, returnByValue: true, silent: true });
          return r.result && (r.result.value !== undefined ? r.result.value : r.result.description);
        };
        out.stops.push({
          tag: 'p4', col,
          srcHex: await ev(HEX.replace('%s', 'P7n[0][0]')),
          pos: await ev('P7n[0][1]'),
          marker: await ev('P7n[0][2]'),
          k7rMap: await ev('(function(){var o=[];for(var i=0;i<P7n[0][0].length;i++){o.push(Y$d.K7r(i,1))}return o})()'),
        });
      }
    } catch (err) {
      out.notes.push('pauseErr=' + String(err).slice(0, 140));
    }
    save();
    try { await cdp.send('Debugger.resume'); } catch (err) {}
  });

  const click = async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); };

  let btn = null;
  try {
    btn = await page.evaluate(() => {
      const el = document.querySelector('#__startedButton');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
    });
  } catch (err) { out.notes.push('btnErr=' + String(err).slice(0, 100)); }
  if (btn) await click(btn.x, btn.y);
  await page.waitForTimeout(22000);

  let canvas = null;
  try {
    canvas = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      if (!c) return null;
      const b = c.getBoundingClientRect();
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height * 0.85) };
    });
  } catch (err) { out.notes.push('canvasErr=' + String(err).slice(0, 100)); }
  if (canvas) await click(canvas.x, canvas.y);
  await page.waitForTimeout(20000);

  try { await cdp.send('Debugger.disable'); } catch (err) {}
  try { out.wire = await page.evaluate(() => window.__WIRE || []); } catch (err) {}
  save();
  running = false;

  try { await browser.close(); } catch (err) {}
  console.log('stops', out.stops.map((s) => s.tag + '@' + s.col).join(','), 'wire', (out.wire || []).map((w) => w.len));
  console.log('wrote', OUT);
})();
