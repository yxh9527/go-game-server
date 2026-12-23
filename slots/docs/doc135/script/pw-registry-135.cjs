// 在页面里找模块注册表，直接拿到 APIEncryptor（不走断点），再用真实 protobuf 验证 encode。
//
// 依据：crypto chunk 里 K7r 的源码是 `W2[413962].m6PxVml` —— W2 是跨 chunk 的共享注册表；
// 如果它挂在全局，就能直接调用 encode/decode 做任意输入实验，不必每次下断点。
//
// 用法: node doc135/script/pw-registry-135.cjs
// 输出: doc135/script/registry-out.json
const fs = require('fs');
const path = require('path');
const PW = '/Users/walliniliu/.nvm/versions/node/v24.15.0/lib/node_modules/@playwright/cli/node_modules/playwright';
const { chromium } = require(PW);

const BASE =
  'http://127.0.0.1:11042/135/index.html?l=zh&ot=facc6954c1a3e66f727e9a3519673bb3&ops=ca6c797d315e50eeb5c2f9eafc4471ae' +
  '&btt=1&or=%2F%2F127.0.0.1%3A11042&gdid=2196&ogid=135&gid=135&tid=2549511&uid=21310800&vv=45e883' +
  '&vh=verify.pgsoft3.com&__hv=1fa7314e&pop=0' +
  '&merchant=kbEIUVeRNfEXiZJKn3vNqTIp9hD7wMI5kIdO1d%2BQ%2F%2FhlQLB3CYaC4QI6v6wqFj01&loadingStyle=go&testOnline=1';

const OUT = path.join(__dirname, 'registry-out.json');

(async () => {
  const out = { probes: {}, hits: [] };
  const save = () => fs.writeFileSync(OUT, JSON.stringify(out, null, 1));

  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const page = await browser.newPage({ viewport: { width: 1200, height: 830 } });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  page.on('pageerror', () => {});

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

  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(16000);

  const click = async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); };

  const btn = await page.evaluate(() => {
    const el = document.querySelector('#__startedButton');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  });
  if (btn) await click(btn.x, btn.y);
  await page.waitForTimeout(22000);

  // 探测模块系统
  out.probes = await page.evaluate(() => {
    const keys = Object.keys(window).filter((k) => /system|module|require|regis|webpack|chunk|__/i.test(k)).slice(0, 60);
    const sys = window.System;
    return {
      keys,
      hasSystem: typeof sys,
      sysKeys: sys ? Object.keys(sys).slice(0, 30) : null,
      hasReg: !!(sys && sys.registry),
      regSize: sys && sys.registry ? Object.keys(sys.registry).length : null,
      regSample: sys && sys.registry ? Object.keys(sys.registry).slice(0, 20) : null,
    };
  });
  save();

  // 遍历 System.registry / 全局候选，找带 encode/decode 的对象
  out.hits = await page.evaluate(() => {
    const hits = [];
    const seen = new Set();
    const visit = (obj, path, depth) => {
      if (!obj || depth > 4 || seen.has(obj)) return;
      if (typeof obj !== 'object' && typeof obj !== 'function') return;
      seen.add(obj);
      let ks = [];
      try { ks = Object.keys(obj); } catch (e) { return; }
      for (const k of ks) {
        let v;
        try { v = obj[k]; } catch (e) { continue; }
        if (typeof v === 'function' && /^(encode|decode|encrypt|decrypt|transform)/i.test(k)) {
          hits.push({ path: path + '.' + k, fnLen: String(v).length });
        } else if (v && typeof v === 'object' && depth < 4) {
          visit(v, path + '.' + k, depth + 1);
        }
      }
    };
    const reg = window.System && window.System.registry;
    if (reg) {
      for (const id of Object.keys(reg)) {
        let ns;
        try { ns = reg[id] && (reg[id].exports || reg[id]); } catch (e) { continue; }
        visit(ns, 'reg.' + id, 0);
      }
    }
    return hits.slice(0, 40);
  });
  save();

  const canvas = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    if (!c) return null;
    const b = c.getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height * 0.85) };
  });
  if (canvas) await click(canvas.x, canvas.y);
  await page.waitForTimeout(7000);
  out.wire = await page.evaluate(() => window.__WIRE || []);
  save();

  try { await browser.close(); } catch (e) {}
  console.log('probes', JSON.stringify(out.probes).slice(0, 600));
  console.log('hits', (out.hits || []).length, JSON.stringify((out.hits || []).slice(0, 12)));
  console.log('wire', (out.wire || []).map((w) => w.len));
})();
