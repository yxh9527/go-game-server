import { chromium } from "playwright-core";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const url = "http://127.0.0.1:9748/48/index.html?ot=local&l=zh&btt=2&or=%2F%2F127.0.0.1%3A9748";
const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: ["--window-size=500,920"],
});
const ctx = await browser.newContext({ viewport: null });
const page = await ctx.newPage();
page.on("response", (r) => {
  const u = new URL(r.url());
  if (u.pathname.includes("-api/")) log("api", u.pathname, r.status());
});
log("goto");
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 }).catch((e) => log("nav", e.message));
await new Promise((r) => setTimeout(r, 9000));
log("tracing");
const bc = await browser.newBrowserCDPSession();
const chunks = [];
bc.on("Tracing.dataCollected", ({ value }) => {
  for (const x of value) if (x.name === "ProfileChunk") chunks.push(x.args.data.cpuProfile);
});
const complete = new Promise((resolve) => bc.once("Tracing.tracingComplete", resolve));
await bc.send("Tracing.start", {
  categories: "-*,disabled-by-default-v8.cpu_profiler",
  transferMode: "ReportEvents",
});
await new Promise((r) => setTimeout(r, 1500));
await bc.send("Tracing.end");
await complete;
const nodes = new Map();
const freq = new Map();
for (const c of chunks) {
  for (const n of c?.nodes ?? []) nodes.set(n.id, n);
  for (const id of c?.samples ?? []) freq.set(id, (freq.get(id) ?? 0) + 1);
}
log("chunks", chunks.length, "samples", [...freq.values()].reduce((a, b) => a + b, 0));
const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
for (const [id, count] of top) {
  const chain = [];
  let n = nodes.get(id);
  for (let i = 0; n && i < 24; i++) {
    const f = n.callFrame;
    chain.push(`${f.functionName || "(anon)"}@${f.scriptId}:${f.columnNumber}:${String(f.url).split("/").pop()}`);
    n = nodes.get(n.parent);
  }
  console.log("SAMPLES", count, chain);
}
process.exit(0);
