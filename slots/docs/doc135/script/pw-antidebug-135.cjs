// 反调试探针：统计 135 用哪种方式构造 `debugger;` 桩，并证明注入后不再停顿。
//
// 用法：
//   node doc135/script/pw-antidebug-135.cjs probe   只统计，不改写（看原始行为）
//   node doc135/script/pw-antidebug-135.cjs strip   删掉关键字（会被 tamper 检查抓到，页面可能自关）
//
// 真正的关法在 shared/hall-assets.ts 的 elecDevPatch 里（把关键字改成注释），
// 这里保留探针版本，用来说明注入为什么必须同时改 Function.prototype.constructor。
//
// 换成新的 ot/ops 再跑；headless:false 方便肉眼看是否停在 debugger。
const PW = '/Users/walliniliu/.nvm/versions/node/v24.15.0/lib/node_modules/@playwright/cli/node_modules/playwright';
const { chromium } = require(PW);

const MODE = (process.argv[2] || 'probe').trim();
const BASE =
  'http://127.0.0.1:11042/135/index.html?l=zh&ot=facc6954c1a3e66f727e9a3519673bb3&ops=ca6c797d315e50eeb5c2f9eafc4471ae' +
  '&btt=1&or=%2F%2F127.0.0.1%3A11042&gdid=2196&ogid=135&gid=135&tid=2549511&uid=21310800&vv=45e883' +
  '&vh=verify.pgsoft3.com&__hv=1fa7314e&pop=0' +
  '&merchant=kbEIUVeRNfEXiZJKn3vNqTIp9hD7wMI5kIdO1d%2BQ%2F%2FhlQLB3CYaC4QI6v6wqFj01&loadingStyle=go&testOnline=1';

function init(mode) {
  window.__dbg = { viaFunction: 0, viaProtoCtor: 0, viaEval: 0, samples: [] };
  function note(kind, src) {
    if (typeof src === 'string' && src.indexOf('debugger') >= 0) {
      window.__dbg[kind]++;
      if (window.__dbg.samples.length < 8) window.__dbg.samples.push(kind + ': ' + src.slice(0, 140));
    }
  }
  function scrub(src) {
    if (typeof src !== 'string' || mode !== 'strip') return src;
    return src.replace(/debugger\s*;?/g, ';');
  }
  var OF = Function;
  var W = function () {
    var a = [].slice.call(arguments);
    note('viaFunction', a[a.length - 1]);
    if (a.length) a[a.length - 1] = scrub(a[a.length - 1]);
    return OF.apply(null, a);
  };
  W.prototype = OF.prototype;
  window.Function = W;

  var protoCtor = Function.prototype.constructor;
  Object.defineProperty(Function.prototype, 'constructor', {
    configurable: true,
    writable: true,
    value: function () {
      var a = [].slice.call(arguments);
      note('viaProtoCtor', a[a.length - 1]);
      if (a.length) a[a.length - 1] = scrub(a[a.length - 1]);
      return protoCtor.apply(null, a);
    },
  });

  var oEval = window.eval;
  window.eval = function (s) {
    note('viaEval', s);
    return oEval(scrub(s));
  };
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));
  await page.addInitScript(init, MODE);
  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(15000);
  const out = await page.evaluate(() => ({
    title: document.title,
    dbg: window.__dbg,
    frames: performance
      .getEntriesByType('resource')
      .filter((r) => /game-api|web-api/.test(r.name))
      .map((r) => r.name.replace('https://api.xghostx.top', '')),
  }));
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})().catch((e) => {
  console.log('ERR', String(e).slice(0, 400));
  process.exit(1);
});
