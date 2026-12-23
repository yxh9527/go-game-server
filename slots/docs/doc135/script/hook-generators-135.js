async page => {
  // 监听「这些字节/字符是什么时候被生成出来的」——不猜偏移、不比 blob 列号，
  // 直接在生成点挂钩子，用调用栈定位算法。
  //
  // 挂的点：String.fromCharCode / Array.prototype.join / Uint8Array.prototype.set /
  //        Uint8Array.prototype.slice / TextDecoder.prototype.decode / btoa
  // 过滤：只记「长度 20~200 且像字节数组」的调用，避免被渲染/音频刷屏。
  //
  // 用法：playwright-cli --raw run-code --filename=doc135/script/hook-generators-135.js
  // 结果读：playwright-cli --raw eval "JSON.stringify(window.__GEN)"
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

  const installed = await page.evaluate(() => {
    window.__GEN = [];
    const N = 60;
    const looks = (v) => {
      try {
        if (!v) return false;
        const n = v.length;
        if (typeof n !== 'number' || n < 20 || n > 400) return false;
        let num = 0;
        for (let i = 0; i < Math.min(n, 8); i++) if (typeof v[i] === 'number') num++;
        return num >= Math.min(n, 8) - 1;
      } catch (e) {
        return false;
      }
    };
    const hex = (v, k) => {
      let o = '';
      for (let i = 0; i < Math.min(v.length, k); i++) o += (v[i] < 16 ? '0' : '') + (v[i] | 0).toString(16);
      return o;
    };
    const rec = (tag, extra) => {
      if (window.__GEN.length >= N) return;
      try {
        window.__GEN.push(
          Object.assign(
            { tag, st: String(new Error().stack).split('\n').slice(1, 10).map((s) => s.trim().slice(0, 170)) },
            extra || {}
          )
        );
      } catch (e) {}
    };
    const wrap = (obj, key, probe) => {
      const orig = obj[key];
      if (typeof orig !== 'function') return false;
      const w = function (...a) {
        try {
          probe(a, this);
        } catch (e) {}
        return orig.apply(this, a);
      };
      try {
        Object.defineProperty(obj, key, { configurable: true, writable: true, value: w });
      } catch (e) {
        return false;
      }
      return true;
    };

    const out = {};
    out.fromCharCode = wrap(String, 'fromCharCode', (a) =>
      looks(a) ? rec('fromCharCode', { len: a.length, head: hex(a, 12) }) : 0
    );
    out.arrJoin = wrap(Array.prototype, 'join', (a, self) => {
      if (looks(self)) rec('array.join', { len: self.length, head: hex(self, 12), sep: JSON.stringify(a[0]) });
    });
    out.u8set = wrap(Uint8Array.prototype, 'set', (a) =>
      looks(a[0]) ? rec('u8.set', { srcLen: a[0].length, head: hex(a[0], 12) }) : 0
    );
    out.u8slice = wrap(Uint8Array.prototype, 'slice', (a, self) => {
      if (self && self.length >= 20) rec('u8.slice', { selfLen: self.length, args: JSON.stringify(a) });
    });
    out.td = wrap(TextDecoder.prototype, 'decode', (a) =>
      looks(a[0]) ? rec('td.decode', { srcLen: a[0].length, head: hex(a[0], 12) }) : 0
    );
    if (typeof window.btoa === 'function') {
      const ob = window.btoa;
      window.btoa = function (s) {
        if (typeof s === 'string' && s.length >= 20) rec('btoa', { len: s.length });
        return ob.apply(this, arguments);
      };
      out.btoa = true;
    }
    return out;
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
  if (sp) {
    await click(sp.x, sp.y);
    await page.waitForTimeout(9000);
  }
  const gen = await page.evaluate(() => (window.__GEN || []).slice(0, 30));
  return JSON.stringify({ installed, gen }).slice(0, 24000);
}
