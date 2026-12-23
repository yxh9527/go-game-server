import { chromium } from "playwright-core";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const url = "http://127.0.0.1:9748/48/index.html?ot=local&l=zh&btt=2&or=%2F%2F127.0.0.1%3A9748";
const antiDebug = `(() => {
  const Native = Function;
  const Guarded = function () {
    var a = [].slice.call(arguments);
    var s = a.length ? a[a.length - 1] : null;
    if (typeof s === "string" && s.indexOf("debugger") !== -1) a[a.length - 1] = s.replace(/debugger/g, "0");
    return Native.apply(null, a);
  };
  Guarded.prototype = Native.prototype;
  Object.defineProperty(Function.prototype, "constructor", { configurable: true, writable: true, value: Guarded });
  window.Function = Guarded;
})();`;
const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: ["--window-size=500,920"],
});
const ctx = await browser.newContext({ viewport: null });
await ctx.addInitScript({ content: antiDebug });
const page = await ctx.newPage();
page.on("request", (r) => {
  const u = r.url();
  if (u.startsWith("http://127.0.0.1:9748") && !u.includes("/48/assets") && !u.includes("/shared/")) log("REQ", r.method(), u);
});
page.on("response", (r) => {
  const u = r.url();
  if (u.startsWith("http://127.0.0.1:9748") && !u.includes("/48/assets") && !u.includes("/shared/")) log("RES", r.status(), u);
});
page.on("requestfailed", (r) => log("REQFAIL", r.url(), r.failure()?.errorText));
const cdp = await ctx.newCDPSession(page);
cdp.on("Debugger.scriptParsed", (e) => {
  if (e.url.startsWith("blob:") && e.length === 592463) {
    log("script592", e.scriptId, e.url.slice(0, 40));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 18093 } })
      .then((r) => log("trap bp", r.actualLocation?.columnNumber), (err) => log("bp err", err.message));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 478110 } })
      .then((r) => log("L7 bp", r.actualLocation?.columnNumber), (err) => log("L7 bp err", err.message));
  }
  if (e.url.startsWith("blob:") && e.length === 662428) {
    script662Id = e.scriptId;
    log("script662", e.scriptId, e.url.slice(0, 40));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 213520 } })
      .then((r) => log("Bb bp", r.actualLocation?.columnNumber), (err) => log("Bb bp err", err.message));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 214226 } })
      .then((r) => log("t3F bp", r.actualLocation?.columnNumber), (err) => log("t3F bp err", err.message));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 214290 } })
      .then((r) => log("t3F1 bp", r.actualLocation?.columnNumber), (err) => log("t3F1 bp err", err.message));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 216833 } })
      .then((r) => log("g3C bp", r.actualLocation?.columnNumber), (err) => log("g3C bp err", err.message));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 216310 } })
      .then((r) => log("allok bp", r.actualLocation?.columnNumber), (err) => log("allok bp err", err.message));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 216523 } })
      .then((r) => log("allerr bp", r.actualLocation?.columnNumber), (err) => log("allerr bp err", err.message));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 531160 } })
      .then((r) => log("n0T bp", r.actualLocation?.columnNumber), (err) => log("n0T bp err", err.message));
    cdp.send("Debugger.setBreakpoint", { location: { scriptId: e.scriptId, lineNumber: 0, columnNumber: 214930 } })
      .then((r) => log("I2i bp", r.actualLocation?.columnNumber), (err) => log("I2i bp err", err.message));
  }
});
await cdp.send("Debugger.enable");
let pausedCount = 0;
let script662Id = null;
cdp.on("Debugger.paused", async (e) => {
  const top = e.callFrames[0];
  const name = top?.functionName;
  log("PAUSE", e.reason, name, top?.location?.columnNumber, e.callFrames.length);
  const col = top?.location?.columnNumber;
  if (top?.location?.scriptId === script662Id && col >= 214850 && col < 215050) {
    try {
      const r = await cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: top.callFrameId,
        expression: `(() => { try { const a = typeof arguments !== "undefined" ? arguments[0] : "<noargs>"; return JSON.stringify({ fn: ${JSON.stringify(name)}, col: ${col}, type: typeof a, str: String(a && a.stack || a && a.message || a).slice(0, 500) }); } catch (e) { return "ERR " + e.message; } })()`,
        returnByValue: true,
      });
      log("BREAKI2I", r.result?.value, r.exceptionDetails?.text);
    } catch (err) {
      log("I2i evalerr", err.message);
    }
    await cdp.send("Debugger.resume").catch(() => {});
    return;
  }
  if (top?.location?.scriptId === script662Id && col >= 530900 && col < 531450) {
    try {
      const r = await cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: top.callFrameId,
        expression: `(() => { try { const m = T4.R3(531180,T4.Y4()[294](),23,294); const out = { fn: ${JSON.stringify(name)}, col: ${col}, methodName: String(m), i7sKeys: i7S && typeof i7S === "object" ? Object.keys(i7S) : null, i4Type: typeof i7S[4], i4Str: String(i7S[4]).slice(0, 120), i5Type: typeof i7S[5], i5Str: String(i7S[5]).slice(0, 120), i6: String(i7S[6]).slice(0, 120), n28Type: typeof N2k[8], n28Str: String(N2k[8]).slice(0, 120), o1fKeys: B6F && B6F[0] && B6F[0][0] ? Object.keys(B6F[0][0]).slice(0, 12) : null, o1fVals: B6F && B6F[0] && B6F[0][0] ? Object.fromEntries(Object.entries(B6F[0][0]).map(([k, v]) => [k, typeof v + ":" + String(v).slice(0, 80)])) : null }; return JSON.stringify(out); } catch (e) { return "ERR " + e.message; } })()`,
        returnByValue: true,
      });
      log("BREAKN0T", r.result?.value, r.exceptionDetails?.text);
    } catch (err) {
      log("n0T evalerr", err.message);
    }
    await cdp.send("Debugger.resume").catch(() => {});
    return;
  }
  if (top?.location?.scriptId === script662Id && col >= 216300 && col < 216700) {
    try {
      const expr = col < 216500
        ? `(() => { try { const a = v3Z; const out = { col: ${col}, len: a && a.length, a0Type: typeof a[0], a0Str: String(a[0]).slice(0, 100), a1Type: typeof a[1], a1Keys: a[1] && typeof a[1] === "object" ? Object.keys(a[1]).slice(0, 12) : null }; if (a[1] && typeof a[1] === "object") { out.a1Vals = Object.fromEntries(Object.entries(a[1]).map(([k, v]) => [k, typeof v + ":" + String(v).slice(0, 80)])); } return JSON.stringify(out); } catch (e) { return "ERR " + e.message; } })()`
        : `(() => { try { return JSON.stringify({ col: ${col}, argStr: String(arguments[0] && arguments[0].message || arguments[0]).slice(0, 200) }); } catch (e) { return "ERR " + e.message; } })()`;
      const r = await cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: top.callFrameId,
        expression: expr,
        returnByValue: true,
      });
      log("BREAKALL", r.result?.value, r.exceptionDetails?.text);
    } catch (err) {
      log("all evalerr", err.message);
    }
    await cdp.send("Debugger.resume").catch(() => {});
    return;
  }
  const g3c = e.callFrames.find((f) => f.functionName === "g3C");
  if (g3c) {
    try {
      const r = await cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: g3c.callFrameId,
        expression: `(() => { try { window.__probe = { p6: "unset", p7: "unset" }; try { f_v[6].then((v) => { window.__probe.p6 = "ok:" + typeof v + ":" + String(v).slice(0, 80); }, (e) => { window.__probe.p6 = "err:" + typeof e + ":" + String(e && e.message || e).slice(0, 200); }); } catch (e) { window.__probe.p6 = "sync:" + e.message; } try { v_z[7].then((v) => { window.__probe.p7 = "ok:" + typeof v + ":" + (v && typeof v === "object" ? Object.keys(v).join(",") : String(v).slice(0, 80)); }, (e) => { window.__probe.p7 = "err:" + typeof e + ":" + String(e && e.message || e).slice(0, 200); }); } catch (e) { window.__probe.p7 = "sync:" + e.message; } return JSON.stringify({ kStr: String(K$3), evName: n2y.d43(T4.n2(214569,T4.Y4()[99](),3907,99)), onMethod: n2y.S5u(T4.R3(215233,T4.Y4()[31](),1067,31)), allMethod: n2y.S5u(T4.R3(215288,T4.Y4()[15](),3903,15)), thenMethod: n2y.d43(975), d1649: n2y.d43(1649), d572: n2y.S5u(572), d1360: n2y.d43(1360), f9method: n2y.d43(T4.R3(214087,T4.Y4()[38](),3903,38)), f6Type: typeof f_v[6], v7Type: typeof v_z[7] }); } catch (e) { return "ERR " + e.message; } })()`,
        returnByValue: true,
      });
      log("BREAKG3C", r.result?.value, r.exceptionDetails?.text);
    } catch (err) {
      log("g3C evalerr", err.message);
    }
    await cdp.send("Debugger.resume").catch(() => {});
    return;
  }
  const t3f = e.callFrames.find((f) => f.functionName === "t3F");
  if (t3f) {
    try {
      const r = await cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: t3f.callFrameId,
        expression: `(() => { try { const c = j8B[0][p$q]; const state = String(j8B[0] && j8B[0][0] && j8B[0][0][n2y.S5u(h72)]); const out = { state, sentCall: null, cLabel: c && c.label, cTrys: c && c.trys, sentProp: c && c.sent }; if (state === "1") { try { out.sentCall = c.sent(); } catch (e) { out.sentErr = e.message; } } return JSON.stringify(out); } catch (e) { return "ERR " + e.message; } })()`,
        returnByValue: true,
      });
      log("BREAKT3F", r.result?.value, r.exceptionDetails?.text);
    } catch (err) {
      log("t3F evalerr", err.message);
    }
    await cdp.send("Debugger.resume").catch(() => {});
    return;
  }
  const bb = e.callFrames.find((f) => f.functionName === "B$B");
  if (bb) {
    try {
      const r = await cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: bb.callFrameId,
        expression: `(() => { try { return JSON.stringify({ m462127: n2y.S5u(T4.R3(462127,T4.Y4()[764](),619,764)), e711: n2y.d43(711), f1090: n2y.S5u(1090), f1766: n2y.d43(1766), f367: n2y.d43(367), d2081: n2y.d43(2081), m531180: String(T4.R3(531180,T4.Y4()[294](),23,294)), m213021: n2y.S5u(T4.R3(213021,T4.Y4()[14](),1819,14)), f424: n2y.S5u(424), d202: n2y.S5u(202), d183: n2y.d43(183), d1649: n2y.d43(1649), f1649: n2y.d43(1649) }); } catch (e) { return "ERR " + e.message; } })()`,
        returnByValue: true,
      });
      log("BREAKB", r.result?.value, r.exceptionDetails?.text);
    } catch (err) {
      log("Bb evalerr", err.message);
    }
    await cdp.send("Debugger.resume").catch(() => {});
    return;
  }
  const l7frame = e.callFrames.find((f) => f.functionName === "L7");
  if (l7frame) {
    try {
      const f = l7frame.callFrameId;
      const r = await cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: f,
        expression: `(() => { try { const ev = j6Z[79].context.event; const m = ev.manager; let cb = null; for (const s of Object.getOwnPropertySymbols(m)) { const v = m[s]; if (v && typeof v === "object" && "Game.RequestSession" in v) { const item = v["Game.RequestSession"]; cb = (Array.isArray(item) ? item[0] : item).callback; } } if (!cb) return "no-cb"; const ctx = { payload: undefined, response: false, responseCb: function () {}, callbackRef: function () {}, error: undefined }; try { cb(ctx); return JSON.stringify({ ok: true, responseKeys: ctx.response && Object.keys(ctx.response).slice(0, 30), types: ctx.response && Object.fromEntries(Object.entries(ctx.response).map(([k, v]) => [k, typeof v])) }); } catch (err) { return JSON.stringify({ ok: false, err: String(err), stack: String(err.stack).slice(0, 800) }); } } catch (err) { return String(err); } })()`,
        returnByValue: true,
      });
      log("L7FRAME", r.result?.value, r.exceptionDetails?.text);
    } catch (err) {
      log("L7 evalerr", err.message);
    }
    await cdp.send("Debugger.resume").catch(() => {});
    return;
  }
  if (name !== "y4tagq$") {
    await cdp.send("Debugger.resume").catch(() => {});
    return;
  }
  pausedCount++;
  log("PAUSED", e.reason, name, e.callFrames.map((f) => `${f.functionName || "(anon)"}@${f.location.columnNumber}`));
  try {
    const mf = e.callFrames.find((f) => f.functionName === "m$v");
    if (mf) {
      const expr = `(() => { try { const ev = j6Z[79].event; const names = Object.keys(ev).slice(0, 30); const m = {}; for (const k of names) { const v = ev[k]; m[k] = typeof v === "object" && v ? Object.keys(v).slice(0, 10) : (typeof v === "function" ? "fn" : v); } return JSON.stringify({ j79Keys: Object.keys(j6Z[79]).slice(0, 12), evKeys: names, evProto: ev && Object.keys(Object.getPrototypeOf(ev) || {}).slice(0, 20), detail: m }); } catch (err) { return String(err); } })()`;
      const r = await cdp.send("Debugger.evaluateOnCallFrame", { callFrameId: mf.callFrameId, expression: expr, returnByValue: true });
      log("MFRAME", r.result?.value, r.exceptionDetails?.text);
    }
    for (const fn of ["M6G"]) {
      const f = e.callFrames.find((x) => x.functionName === fn);
      if (f) {
        const r2 = await cdp
          .send("Debugger.evaluateOnCallFrame", {
            callFrameId: f.callFrameId,
            expression: `(() => { try { return JSON.stringify({ p622194: n2y.d43(T4.R3(622194,T4.Y4()[101](),7695,101)), p623385: n2y.S5u(T4.n2(623385,T4.Y4()[150](),3903,150)), p624585: n2y.d43(T4.R3(624585,T4.Y4()[990](),15,990)), p623140: n2y.d43(T4.n2(623140,T4.Y4()[477](),6599,477)), p624857: String(T4.R3(624857,T4.Y4()[396](),3,396)), p624666: String(T4.n2(624666,T4.Y4()[662](),3,662)), p214664: n2y.d43(T4.R3(214664,T4.Y4()[86](),3,86)), p214383: String(T4.n2(214383,T4.Y4()[94](),11,94)), p213501: n2y.d43(T4.R3(213501,T4.Y4()[10](),4863,10)), p215490: n2y.S5u(T4.R3(215490,T4.Y4()[52](),1467,52)), p1031: n2y.d43(1031), p2211: n2y.S5u(2211), p1060: n2y.d43(1060), p1532: n2y.d43(1532), p2290: n2y.S5u(2290), p1426: n2y.d43(1426), p1539: n2y.d43(1539), p183: n2y.S5u(183), p1312: n2y.d43(1312), p7: n2y.S5u(7), p1222: n2y.S5u(1222), p1593: n2y.S5u(1593) }); } catch (err) { return String(err); } })()`,
            returnByValue: true,
          })
          .catch((err) => ({ result: { value: err.message } }));
        log("CALLER", fn, r2.result?.value);
      }
    }
  } catch (err) {
    log("evalerr", err.message);
  }
  await cdp
    .send("Debugger.evaluateOnCallFrame", { callFrameId: top.callFrameId, expression: "d5 = 1", returnByValue: true })
    .catch((err) => log("skip err", err.message));
  await cdp.send("Debugger.resume").catch(() => {});
});
log("goto");
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 }).catch((e) => log("nav", e.message));
log("goto done");
for (let i = 0; i < 6; i++) {
  await new Promise((r) => setTimeout(r, 2000));
      const state = await page
        .evaluate(() => ({ ready: !!document.querySelector("#__startedButton"), body: document.body.innerText.slice(-60), probe: window.__probe }))
    .catch((e) => e.name);
  log("state", i, state);
  if (state && state.ready) break;
}
log("pausedCount", pausedCount);
process.exit(0);
