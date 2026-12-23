// 本地入口 + 线上接口的端到端验证：进游戏、转两次、数 `Debugger.paused`。
// 关掉反调试后 pausedIn6s 必须是 []，否则说明注入没生效。
//
// 用法：node doc135/script/pw-play-135.cjs   （换新 ot/ops 后先改 BASE）
const PW = '/Users/walliniliu/.nvm/versions/node/v24.15.0/lib/node_modules/@playwright/cli/node_modules/playwright';
const { chromium } = require(PW);

const BASE =
  'http://127.0.0.1:11042/135/index.html?l=zh&ot=facc6954c1a3e66f727e9a3519673bb3&ops=ca6c797d315e50eeb5c2f9eafc4471ae' +
  '&btt=1&or=%2F%2F127.0.0.1%3A11042&gdid=2196&ogid=135&gid=135&tid=2549511&uid=21310800&vv=45e883' +
  '&vh=verify.pgsoft3.com&__hv=1fa7314e&pop=0' +
  '&merchant=kbEIUVeRNfEXiZJKn3vNqTIp9hD7wMI5kIdO1d%2BQ%2F%2FhlQLB3CYaC4QI6v6wqFj01&loadingStyle=go&testOnline=1';

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.accept().catch(() => {}));

  const cdp = await page.context().newCDPSession(page);
  const net = [];
  cdp.on('Network.requestWillBeSent', (e) => {
    if (e.request.method !== 'OPTIONS' && /api\.xghostx/.test(e.request.url)) {
      net.push(e.request.url.replace('https://api.xghostx.top', '') + ' ' + (e.request.postData ? e.request.postData.length + 'B' : ''));
    }
  });
  await cdp.send('Network.enable');

  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(15000);

  const click = async (x, y, wait) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(70);
    await page.mouse.up();
    await page.waitForTimeout(wait);
  };
  const start = await page.evaluate(() => {
    const el = document.getElementById('__startedButton');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  });
  if (start) await click(start.x, start.y, 9000);
  await page.screenshot({ path: '/tmp/pw/after-start.png' });

  // Spin 按钮在画布底部中间偏下，和开屏按钮不重合。
  const spin = await page.evaluate(() => {
    const c = document.querySelector('canvas').getBoundingClientRect();
    return { x: Math.round(c.x + c.width / 2), y: Math.round(c.y + c.height - 72) };
  });
  await click(spin.x, spin.y, 9000);
  await click(spin.x, spin.y, 9000);
  await page.screenshot({ path: '/tmp/pw/after-spin.png' });

  // 挂着 Debugger 观察 6 秒：还有 debugger 桩在跑的话这里会一直有 paused 事件。
  const paused = [];
  cdp.on('Debugger.paused', (e) => {
    const f = e.callFrames[0];
    paused.push((f && f.url ? f.url.slice(-20) : '') + ':' + (f && f.location ? f.location.lineNumber : ''));
    cdp.send('Debugger.resume').catch(() => {});
  });
  await cdp.send('Debugger.enable');
  await page.waitForTimeout(6000);
  await cdp.send('Debugger.disable');
  await cdp.detach();

  console.log(
    JSON.stringify({ start: !!start, spin, net, pausedIn6s: paused, spins: net.filter((u) => /Spin/.test(u)) }, null, 1),
  );
  await browser.close();
})().catch((e) => {
  console.log('ERR', String(e).slice(0, 300));
  process.exit(1);
});
