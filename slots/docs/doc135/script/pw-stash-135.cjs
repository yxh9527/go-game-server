// 一次性把闭包里的加解密函数挂到 window，之后所有验证都用 page.evaluate 调，不再 spin。
//
// 为什么之前每次都要 spin：P4 / f6 / 导出表都活在 b4d9192613 的 IIFE 闭包里，页面没有任何全局句柄；
// 只有断点命中时才能用 Debugger.evaluateOnCallFrame 拿到 ---------------------------
// 这个脚本只 spin 一次：停一次 → 找到含 shuffle/deshuffle/postRequest 的导出对象 → 挂 window → resume。
// 后续（同一进程内）所有试验都在页面上下文直接调，不再下断点、不再点转盘。
//
// 用法: node doc135/script/pw-stash-135.cjs
// 输出: doc135/script/stash-out.json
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
const OUT = path.join(__dirname, 'stash-out.json');

const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'p4-vectors-135.json'), 'utf8')).vectors;

(async () => {
  const out = { notes: [], stashed: {}, tests: [] };
  const save = () => fs.writeFileSync(OUT, JSON.stringify(out, null, 1));

  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  page.on('pageerror', () => {});

  const cdp = await page.context().newCDPSession(page);
  const scripts = [];
  cdp.on('Debugger.scriptParsed', (e) => { if (e.length) scripts.push({ id: e.scriptId, len: e.length }); });

  await cdp.send('Debugger.enable');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(16000);

  const target = scripts.filter((x) => x.len === CRYPTO_LEN).pop();
  out.notes.push('target=' + JSON.stringify(target || null));
  if (!target) throw new Error('crypto chunk not found');
  await cdp.send('Debugger.setBreakpoint', { location: { scriptId: target.id, lineNumber: 0, columnNumber: COL_CALL } });

  let fire = null;
  const paused = new Promise((r) => { fire = r; });
  cdp.on('Debugger.paused', (e) => { if (fire) { const f = fire; fire = null; f(e); } });

  const click = async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); };

  let btn = null;
  try {
    btn = await page.evaluate(() => {
      const el = document.querySelector('#__startedButton');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
    });
  } catch (e) { out.notes.push('btnErr=' + String(e).slice(0, 100)); }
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
  } catch (e) { out.notes.push('canvasErr=' + String(e).slice(0, 100)); }
  if (canvas) await click(canvas.x, canvas.y);

  const ev = await Promise.race([paused, new Promise((r) => setTimeout(() => r(null), 25000))]);
  out.notes.push('paused=' + !!ev);

  if (ev) {
    const frame = ev.callFrames[0].callFrameId;
    const evaluated = async (expr) => {
      const r = await cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: frame, expression: expr, returnByValue: true, silent: true });
      return r.result && (r.result.value !== undefined ? r.result.value : r.result.description);
    };

    // 在 W2 注册表里找带 shuffle / postRequest 键的对象
    out.stashed.found = await evaluated(`(function(){
      var hits=[];
      try {
        var keys=Object.keys(W2);
        for (var i=0;i<keys.length;i++){
          var v=W2[keys[i]];
          if(!v||typeof v!=='object') continue;
          var ks=Object.keys(v);
          if(ks.indexOf('shuffle')>=0||ks.indexOf('deshuffle')>=0||ks.indexOf('unshuffle')>=0){
            hits.push({k:keys[i],keys:ks.join(',')});
          }
        }
      } catch(e) { return 'ERR '+e.message; }
      return JSON.stringify(hits.slice(0,6));
    })()`);

    // 挂到 window
    out.stashed.stash = await evaluated(`(function(){
      window.__P4 = P4;
      window.__Y$d = Y$d;
      var hits=[],keys=Object.keys(W2);
      for (var i=0;i<keys.length;i++){
        var v=W2[keys[i]];
        if(!v||typeof v!=='object') continue;
        var ks=Object.keys(v);
        if(ks.indexOf('shuffle')>=0&&ks.indexOf('postRequest')>=0){ window.__API=v; hits.push(keys[i]); }
      }
      return JSON.stringify({api:hits.slice(0,3), p4: typeof window.__P4, hasW2: true});
    })()`);
    save();
  }

  try { await cdp.send('Debugger.resume'); } catch (e) {}
  try { await cdp.send('Debugger.disable'); } catch (e) {}
  await page.waitForTimeout(3000);

  // ---- 以下全部不需要断点、不需要 spin ----
  out.notes.push('api=' + (await page.evaluate(() => (window.__API ? Object.keys(window.__API).join(',') : 'none'))));

  out.tests = await page.evaluate((vecs) => {
    const hex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('');
    const unhex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
    const out = [];
    const api = window.__API || {};
    const deshuffleKey = Object.keys(api).find((k) => /deshuffle|unshuffle/i.test(k));
    for (const v of vecs) {
      const pb = unhex(v.protobuf_hex);
      const wire = unhex(v.wire_hex);
      const rec = { marker: v.marker, pbLen: pb.length, wireLen: wire.length };
      // 1) shuffle(protobuf, marker) 是否等于 wire
      try { rec.shuffleMatchesWire = hex(api.shuffle(pb.slice(), v.marker)) === v.wire_hex; }
      catch (e) { rec.shuffleErr = String(e).slice(0, 120); }
      // 2) deshuffle(wire) 是否回到 protobuf
      if (deshuffleKey) {
        try {
          const back = api[deshuffleKey](wire.slice());
          rec.deshuffleHex = hex(back);
          rec.deshuffleMatchesPb = rec.deshuffleHex === v.protobuf_hex;
        } catch (e) { rec.deshuffleErr = String(e).slice(0, 120); }
      }
      out.push(rec);
    }
    return { deshuffleKey, apiKeys: Object.keys(api), out };
  }, vectors);
  save();

  try { await browser.close(); } catch (e) {}
  console.log('found', out.stashed.found);
  console.log('stash', out.stashed.stash);
  console.log('api', out.notes.slice(-1)[0]);
  console.log('tests', JSON.stringify(out.tests && out.tests.out));
})();
