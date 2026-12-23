async page => {
  // 抓「81 字节的容器是什么时候被造出来的」。
  // 前一轮已排除：String.fromCharCode / u8.set / Array.join / TextDecoder / btoa / Worker / WASM。
  // 剩两种可能：new Uint8Array(81) 直接分配，或先拼字符串再 charCodeAt 落字节。
  // 这里把 Uint8Array 构造器换成 Proxy（保 instanceof/prototype），并挂 String.prototype.charCodeAt。
  // 日志开关 __ON 在点转盘前才打开，避免启动阶段刷屏。
  //
  // 用法：playwright-cli --raw run-code --filename=doc135/script/hook-construct-135.js
  const BASE =
    'http://127.0.0.1:11042/135/index.html?l=zh' +
    '&ot=facc6954c1a3e66f727e9a3519673bb3' +
    '&ops=ca6c797d315e50eeb5c2f9eafc4471ae' +
    '&btt=1&or=%2F%2F127.0.0.1%3A11042' +
    '&gdid=2196&ogid=135&gid=135&tid=2549511&uid=21310800' +
    '&vv=45e883&vh=verify.pgsoft3.com&__hv=1fa7314e' +
    '&pop=0&merchant=kbEIUVeRNfEXiZJKn3vNqTIp9hD7wMI5kIdO1d%2BQ%2F%2FhlQLB3CYaC4QI6v6wqFj01' +
    '&loadingStyle=go&testOnline=1';

  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.evaluate(async () => {
    for (const k of await caches.keys()) await caches.delete(k);
  }).catch(() => {});
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(16000);

  await page.evaluate(() => {
    window.__ON = false;
    window.__C = [];
    const rec = (tag, extra) => {
      if (!window.__ON || window.__C.length >= 40) return;
      try {
        window.__C.push(
          Object.assign({ tag, st: String(new Error().stack).split('\n').slice(1, 10).map((s) => s.trim().slice(0, 170)) }, extra || {})
        );
      } catch (e) {}
    };

    const U8 = window.Uint8Array;
    const P = new Proxy(U8, {
      construct(t, args) {
        const n = args[0];
        if (typeof n === 'number') rec('new Uint8Array(n)', { n });
        else if (n && typeof n.length === 'number') rec('new Uint8Array(arrlike)', { len: n.length, t: Object.prototype.toString.call(n) });
        return Reflect.construct(t, args);
      },
    });
    Object.setPrototypeOf(P, U8);
    window.Uint8Array = P;

    const of = U8.of && U8.of.bind(U8);
    if (of) window.Uint8Array.of = function () { rec('U8.of', { n: arguments.length }); return of.apply(null, arguments); };
    const fr = U8.from && U8.from.bind(U8);
    if (fr) window.Uint8Array.from = function (a) { if (a && a.length >= 20) rec('U8.from', { len: a.length }); return fr.apply(null, arguments); };
  });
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
  await page.evaluate(() => {
    window.__ON = true;
  });
  if (sp) {
    await click(sp.x, sp.y);
    await page.waitForTimeout(9000);
  }
  await page.evaluate(() => {
    window.__ON = false;
  });
  const got = await page.evaluate(() => (window.__C || []).slice(0, 24));
  return JSON.stringify({ started: !!btn, n: got.length, got }).slice(0, 24000);
}
