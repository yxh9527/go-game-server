async page => {
  // CDP 断点：命中 pt.slice() 那一句后暂停，导出调用帧 / 作用域变量 / 该处源码。
  //
  // 关键顺序（踩过的坑）：断点必须等**启动阶段跑完**再下。
  // 启动时的 GameInfo/Get 是二进制请求，同样会经过这一段，早下断点会把登录流程停住，
  // 后面的 page.evaluate 会报 "Execution context was destroyed"。
  //
  // 用法：playwright-cli --raw run-code --filename=doc135/script/breakpoint-135.js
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

  // 启动完成后再挂 Debugger
  const cdp = await page.context().newCDPSession(page);
  const pausedEvents = [];
  cdp.on('Debugger.paused', (e) => pausedEvents.push(e));
  await cdp.send('Debugger.enable');
  const bp = await cdp.send('Debugger.setBreakpointByUrl', {
    lineNumber: 0,
    columnNumber: 423486,
    urlRegex: '^blob:',
  });

  if (sp) await click(sp.x, sp.y);

  const t0 = Date.now();
  while (!pausedEvents.length && Date.now() - t0 < 20000) await page.waitForTimeout(250);

  const out = { bp, paused: pausedEvents.length, frames: [], vars: [], src: null };
  if (pausedEvents.length) {
    const ev = pausedEvents[0];
    out.reason = ev.reason;
    out.frames = (ev.callFrames || []).slice(0, 6).map((f) => ({
      fn: f.functionName,
      url: String(f.url || '').slice(-16),
      line: f.location && f.location.lineNumber,
      col: f.location && f.location.columnNumber,
    }));
    const cf = ev.callFrames[0];
    try {
      const src = await cdp.send('Debugger.getScriptSource', { scriptId: cf.location.scriptId });
      const s = src.scriptSource || '';
      out.srcLen = s.length;
      out.src = s.slice(423100, 423900);
    } catch (e) {
      out.srcErr = String(e).slice(0, 100);
    }
    for (const sc of cf.scopeChain || []) {
      if (!sc.object || !sc.object.objectId) continue;
      if (!/^(local|closure|block)$/.test(sc.type)) continue;
      try {
        const pr = await cdp.send('Runtime.getProperties', { objectId: sc.object.objectId, ownProperties: true });
        for (const p of pr.result || []) {
          const v = p.value || {};
          if (v.type === 'string') out.vars.push({ scope: sc.type, name: p.name, t: 'str', v: String(v.value).slice(0, 140) });
          else if (v.type === 'number') out.vars.push({ scope: sc.type, name: p.name, t: 'num', v: v.value });
          else if (v.type === 'object') out.vars.push({ scope: sc.type, name: p.name, t: v.className || 'obj', v: String(v.description || '').slice(0, 140) });
        }
      } catch (e) {}
    }
    await cdp.send('Debugger.resume').catch(() => {});
  }
  await cdp.send('Debugger.disable').catch(() => {});
  await cdp.detach().catch(() => {});
  return JSON.stringify(out).slice(0, 26000);
}
