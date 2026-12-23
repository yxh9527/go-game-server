import { chromium } from "/Users/walliniliu/projects/go-game-server/node_modules/playwright-core/index.mjs";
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
process.on("exit", (c) => console.log("PROCESS EXIT", c));
const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: ["--window-size=500,920"],
});
browser.on("disconnected", () => console.log("BROWSER DISCONNECTED"));
const ctx = await browser.newContext({ viewport: null });
await ctx.addInitScript({ content: antiDebug });
const page = await ctx.newPage();
page.on("close", () => console.log("PAGE CLOSE", page.url()));
page.on("crash", () => console.log("PAGE CRASH"));
page.on("console", (m) => {
  const t = m.text();
  if (!t.includes("devtools")) console.log("CONSOLE", m.type(), t.slice(0, 300));
});
page.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 500)));
await page
  .goto("http://127.0.0.1:9748/48/index.html?ot=local&l=zh&btt=2&or=%2F%2F127.0.0.1%3A9748", {
    waitUntil: "domcontentloaded",
    timeout: 15000,
  })
  .catch((e) => console.log("NAV", e.message));
for (let i = 0; i < 8; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  try {
    const state = await page.evaluate(() => ({
      ready: !!document.querySelector("#__startedButton"),
      text: document.body.innerText.slice(-100),
      href: location.href,
    }));
    console.log("STATE", i, JSON.stringify(state));
    if (state.ready) break;
  } catch (e) {
    console.log("STATEERR", i, e.message);
    break;
  }
}
await page
  .screenshot({ path: "/tmp/test48-clean2.png" })
  .catch((e) => console.log("SHOTERR", e.message));
console.log("FINAL_URL", page.url());
await browser.close().catch((e) => console.log("CLOSEERR", e.message));
console.log("DONE");
