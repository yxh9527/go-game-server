// 在断点帧里直接调用 P4 / h0 / K7r，验证算法并还原映射表。
//
// 为什么在帧里算：P4 和它的闭包依赖（h0 / K7r / X6g / Y$d）都在 b4d9192613 的 IIFE 里，
// 外部拿不到；断点暂停时用 Debugger.evaluateOnCallFrame 就等于站在闭包里执行代码，
// 不用改文件、不用清缓存。
//
// 用法：node doc135/script/pw-p4-verify-135.cjs
// 输出：doc135/script/p4-verify-out.json
const fs = require('fs');
const path = require('path');
const PW =
  '/Users/walliniliu/.nvm/versions/node/v24.15.0/lib/node_modules/@playwright/cli/node_modules/playwright';
const { chromium } = require(PW);

const OUT = path.join(__dirname, 'p4-verify-out.json');
const BASE =
  'http://127.0.0.1:11042/135/index.html?l=zh&ot=facc6954c1a3e66f727e9a3519673bb3&ops=ca6c797d315e50eeb5c2f9eafc4471ae' +
  '&btt=1&or=%2F%2F127.0.0.1%3A11042&gdid=2196&ogid=135&gid=135&tid=2549511&uid=21310800&vv=45e883' +
  '&vh=verify.pgsoft3.com&__hv=1fa7314e&pop=0' +
  '&merchant=kbEIUVeRNfEXiZJKn3vNqTIp9hD7wMI5kIdO1d%2BQ%2F%2FhlQLB3CYaC4QI6v6wqFj01&loadingStyle=go&testOnline=1';

// pairs-135.json 里的第 2 条（Spin）
const PT = '0a206361366337393764333135653530656562356332663965616663343437316165100118022a13323038353637323033333732313732363135316203305f43a9017b14ae47e17a943fb00101c00100';
const WIRE = '323647383701356437f2143537636602309431627b610301e165c07a2a33014365323031373336610139136330315f393100103f6237340163a966300aae6520656118313335';

const hexOf = (h) => `'${h}'`;
const EXPRS = {
  shapes: `JSON.stringify({p4:typeof P4, h0:typeof h0, K7r:typeof K7r, mark:(typeof X6g!=='undefined'&&X6g)?String(X6g[9]):'?'})`,
  k7r80: `JSON.stringify(Array.from({length:80},function(_,i){return K7r(i,1)}))`,
  k7rFirst: `JSON.stringify([K7r(0,1),K7r(1,1),K7r(8,1),K7r(9,1),K7r(10,1),K7r(79,1),K7r(80,1)])`,
  h0samples: `JSON.stringify([h0(0),h0(1),h0(2),h0(Date.now()),h0(Date.now()+1)])`,
  p4probe: `(function(){
    var pt=new Uint8Array(${hexOf(PT)}.match(/../g).map(function(x){return parseInt(x,16)}));
    var wire=${hexOf(WIRE)};
    var marks=[X6g&&X6g[9],0,6,40,61,242,pt.length];
    var out=[];
    for (var i=0;i<marks.length;i++){
      try{
        var m=marks[i];
        var r=P4(pt,m);
        var hx=Array.prototype.map.call(r,function(b){return (b<16?'0':'')+b.toString(16)}).join('');
        out.push({marker:m, len:r.length, head:hx.slice(0,24), match:hx===wire});
      }catch(e){out.push({marker:marks[i],err:String(e).slice(0,80)});}
    }
    return JSON.stringify(out);
  })()`,
  p4repeat: `(function(){
    var pt=new Uint8Array(${hexOf(PT)}.match(/../g).map(function(x){return parseInt(x,16)}));
    var a=P4(pt,6), b=P4(pt,6);
    return JSON.stringify({same:Array.prototype.every.call(a,function(v,i){return v===b[i]}), lenA:a.length, posA:Array.prototype.indexOf.call(a,6)});
  })()`,
};

const result = { at: new Date().toISOString(), notes: [], evals: {} };
const save = () => fs.writeFileSync(OUT, JSON.stringify(result, null, 1));

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.accept().catch(() => {}));

  let cdp = null;
  const hardStop = setTimeout(async () => {
    result.notes.push('hard timeout');
    try { if (cdp) await cdp.send('Debugger.resume'); } catch (e) {}
    save();
    try { await browser.close(); } catch (e) {}
    console.log('TIMEOUT');
  }, 150000);

  try {
    await page.evaluate(async () => {
      for (const k of await caches.keys()) await caches.delete(k);
    }).catch(() => {});
    cdp = await page.context().newCDPSession(page);
    const scripts = [];
    cdp.on('Debugger.scriptParsed', (e) => { if (e.length) scripts.push({ id: e.scriptId, len: e.length, url: e.url }); });
    await cdp.send('Debugger.enable');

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

    let done = false;
    let resolveFirst;
    const firstPause = new Promise((r) => (resolveFirst = r));

    cdp.on('Debugger.paused', async (ev) => {
      const hit = (ev.hitBreakpoints || []).slice();
      if (!hit.length) {
        try { await cdp.send('Debugger.resume'); } catch (e) {}
        return;
      }
      if (done) {
        try { await cdp.send('Debugger.resume'); } catch (e) {}
        return;
      }
      done = true;
      const cf = ev.callFrames[0];
      result.frame = { fn: cf.functionName, url: String(cf.url || '').slice(-18), col: cf.location.columnNumber };
      for (const [k, expr] of Object.entries(EXPRS)) {
        try {
          const r = await cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: cf.callFrameId, expression: expr, returnByValue: true });
          result.evals[k] = r.result && r.result.value !== undefined ? r.result.value : r;
        } catch (e) {
          result.evals[k] = { err: String(e).slice(0, 160) };
        }
        save();
      }
      try { await cdp.send('Debugger.resume'); } catch (e) {}
      resolveFirst(true);
    });

    const target = scripts.filter((x) => x.len === 661903).pop();
    result.scriptCount = scripts.length;
    result.target = target || null;
    if (!target) throw new Error('crypto chunk (len 661903) not found');
    await cdp.send('Debugger.setBreakpoint', { location: { scriptId: target.id, lineNumber: 0, columnNumber: 423486 } });

    if (sp) await click(sp.x, sp.y);
    await Promise.race([firstPause, page.waitForTimeout(25000)]);
    await page.waitForTimeout(500);
  } catch (e) {
    result.notes.push('ERR ' + String(e).slice(0, 200));
  }

  clearTimeout(hardStop);
  try { if (cdp) await cdp.send('Debugger.disable'); } catch (e) {}
  try { await browser.close(); } catch (e) {}
  save();
  console.log('keys', Object.keys(result.evals));
  console.log('wrote', OUT);
})();
