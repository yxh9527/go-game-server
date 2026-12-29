import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { createHttpHandlers } from "../../slots/src/http/handler";
import { openSlots } from "../../slots/src/rpc/index";
import { checkLegacyHistory } from "../../slots/tests/legacyHistory";

test("旺旺旺 v2 表单、押宝幂等、余额、重连、整局历史和汇总", async t => {
  const services = await openSlots({ env: "dev" }, true, console);
  services.random = n => n - 1;
  const messages: string[] = [];
  const responseIds: string[] = [];
  const log = { ...console, info: (tag: string, data: string) => {
    if (tag === "slots json") messages.push(data);
  } };
  const app = express();
  app.use("/online", await createHttpHandlers({ dev: false, log, services }));
  app.use(await createHttpHandlers({ dev: true, log, services }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const host = `http://127.0.0.1:${addr.port}`;
  const post = async (path: string, form: Record<string, string>, status = 200) => {
    const res = await fetch(host + path, { method: "POST", body: new URLSearchParams(form) });
    assert.equal(res.status, status, path);
    if (path.startsWith("/online/game-api/")) {
      const requestId = res.headers.get("x-slots-request-id");
      assert.ok(requestId);
      responseIds.push(requestId);
    }
    return res.json();
  };
  const login = await post("/web-api/auth/session/v2/verifySession", {
    gi: "24", pf: "2", btt: "2", otk: "local", tk: "null", l: "zh",
  });
  const form = { atk: login.dt.tk, pf: "2", btt: "2", wk: "0_C", gid: "24" };
  assert.equal(login.dt.geu, "game-api/win-win-won/");
  const api = "/online/game-api/win-win-won/v2/";
  const { dt: initial } = await post(api + "GameInfo/Get", form);
  assert.equal(initial.mxl, 1);
  assert.ok(initial.cs.includes(0.5));
  assert.deepStrictEqual(initial.ls.si.rl, [1, 2, 3]);
  const spin = { ...form, id: initial.ls.si.sid, cs: "0.5", ml: "1", bn: "3" };
  for (const bn of ["", "4", "1.5"]) {
    assert.equal((await post(api + "Spin", { ...spin, bn }, 400)).err.cd, "INVALID_STAKE");
  }
  const [a, b] = await Promise.all([post(api + "Spin", spin), post(api + "Spin", spin)]);
  assert.deepStrictEqual(a, b);
  assert.equal(a.err, null);
  const { si } = a.dt;
  assert.equal(si.tb, 1.5);
  assert.equal(si.tbb, 0.5);
  assert.equal(si.mv, 2);
  assert.equal(si.tw, 0);
  assert.equal(si.bl, initial.bl - 1.5);
  assert.deepEqual(JSON.parse(messages[0]).response.dt.ls.si, initial.ls.si);
  const details = messages.map(line => JSON.parse(line));
  assert.deepEqual(new Set(details.map(item => item.requestId)), new Set(responseIds));
  assert.equal(new Set(responseIds).size, responseIds.length);
  const paid = details.find(item => item.response?.dt?.si?.sid === si.sid);
  assert.deepEqual(paid.response, a);
  assert.equal(paid.request.bn, 3);
  assert.ok(details.some(item => item.response?.err?.cd === "INVALID_STAKE"));
  assert.ok(messages.every(line => !line.includes(login.dt.tk)));
  assert.equal((await post(api + "Spin", { ...spin, bn: "1" }, 400)).err.cd, "STALE_SPIN");
  assert.deepStrictEqual((await post(api + "GameInfo", form)).dt.ls.si, si);
  const next = (await post(api + "Spin", { ...spin, id: si.sid, bn: "1" })).dt.si;
  assert.equal(next.mv, null);
  assert.equal(next.bl, si.bl - 0.5);
  const proxy = "/web-api/game-proxy/v2/";
  const { bh } = (await post(proxy + "BetHistory/Get", form)).dt;
  assert.equal(bh.length, 2);
  const original = bh.find((group: { tid: string }) => group.tid === si.sid);
  assert.deepStrictEqual(original.bd[0].gd, { ...si, _VERS_: 1 });
  // 并发重发只产生一条历史；按请求发起顺序关联，不能让迟到的 GameInfo 改写上一把。
  const exchanges = [
    { seq: 1, si: initial.ls.si }, { seq: 2, id: spin.id, si },
    { seq: 3, id: spin.id, si: b.dt.si }, { seq: 4, id: si.sid, si: next },
  ];
  assert.deepEqual(checkLegacyHistory("24", exchanges, bh), {
    unique: 2, retries: 1, rows: 2, missing: [], pending: [],
  });
  assert.deepEqual(checkLegacyHistory("24", exchanges, [original]).missing, [next.sid]);
  assert.throws(() => checkLegacyHistory("24", [...exchanges.slice(0, 3), { seq: 4, id: "0", si: next }], bh), /请求前驱/);
  assert.throws(() => checkLegacyHistory("24", [...exchanges.slice(0, 2),
    { seq: 3, id: spin.id, si: { ...si, cwc: si.cwc + 1 } }], bh), /重发结果.*cwc/);
  const altered = structuredClone(bh);
  altered[0].bd[0].gd.pcwc = String(altered[0].bd[0].gd.pcwc);
  assert.throws(() => checkLegacyHistory("24", exchanges, altered), /BetHistory 与实际 Spin.*pcwc/);
  const { bs } = (await post(proxy + "BetSummary/Get", form)).dt;
  assert.equal(bs.bc, 2);
  assert.equal(bs.btba, 2);
  assert.equal(bs.btwla, -2);
});
