async page => {
  // playwright-cli run-code 用：清缓存 → 本地壳+线上接口进游戏 → 开转 → 抓同请求的
  // (encode 输出 pt, 实际发出体 wire) 配对。
  //
  // 前提：本地 chunk shared/0dd866175d/d22297d156.9858d.js 已打点（见 mds 里「打点清单」）。
  //   清缓存是必须的：页面走 CacheStorage，改完文件不清缓存拿到的还是旧 chunk，打点会全空。
  //
  // 用法（注意：文件内容必须是一个函数表达式，不要加分号、不要在前面写注释）：
  //   playwright-cli --raw run-code --filename=doc135/script/capture-spin-135.js
  //
  // ot/ops/tid/uid/__hv/merchant 过期就换一份新的（重新登录拿）。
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
  if (sp) {
    for (let i = 0; i < 3; i++) {
      await click(sp.x, sp.y);
      await page.waitForTimeout(6000);
    }
  }
  await page.waitForTimeout(2000);

  const spins = await page.evaluate(() =>
    (window.__REC || []).map((r) => ({ u: r.u, last: r.last, lastLen: r.lastLen, wire: r.wire, wireLen: r.wireLen }))
  );

  return JSON.stringify({ started: !!btn, spins: spins.filter((r) => /Spin|GameInfo/.test(r.u || '')) });
}
