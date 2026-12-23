// 用法：playwright-cli run-code --filename=doc135/script/spin-135.js
// 前提：页面已进入游戏主界面（1536x864 视口下 canvas 覆盖整页）。
//
// 135（赏金大对决）的 canvas 是整块精灵，按钮不在 DOM 里，只能按坐标点：
//   开始按钮 #__startedButton 是 DOM，直接按 rect 求中心
//   转盘按钮是 canvas 内绘制，取 canvas 宽度一半、高度 -72px
//   "确定"弹窗（游戏列表加载失败）在 (598, 486) 附近
async page => {
  page.on('dialog', (d) => d.accept().catch(() => {}));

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

  const spin = await page.evaluate(() => {
    const c = document.querySelector('canvas').getBoundingClientRect();
    return { x: Math.round(c.x + c.width / 2), y: Math.round(c.y + c.height - 72) };
  });

  await click(598, 486, 2000); // 关掉"游戏列表加载失败"提示
  for (let i = 0; i < 3; i++) await click(spin.x, spin.y, 8000);

  return await page.evaluate(() => ({
    spins: (window.__net || [])
      .filter((r) => /v4\/Spin/.test(r.url))
      .map((r) => ({
        status: r.status,
        reqBytes: r.req && r.req.b64 ? (r.req.b64.length * 3) / 4 : 0,
        respBytes: r.resp && r.resp.b64 ? (r.resp.b64.length * 3) / 4 : 0,
      })),
    calls: (window.__net || []).map((r) => r.url.replace('https://api.xghostx.top', '') + ' ' + r.status),
  }));
}
