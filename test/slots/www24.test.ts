import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createHttpHandlers } from "../../slots/src/http/handler";
import { openSlots } from "../../slots/src/rpc/index";

test("旺旺旺 v2 表单、押宝幂等、余额、重连、整局历史和汇总", async t => {
  const services = await openSlots({ env: "dev" }, true, console);
  services.random = n => n - 1;
  const app = await createHttpHandlers({ dev: true, log: console, services });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const host = `http://127.0.0.1:${addr.port}`;
  const post = async (path: string, form: Record<string, string>, status = 200) => {
    const res = await fetch(host + path, { method: "POST", body: new URLSearchParams(form) });
    assert.equal(res.status, status, path);
    return res.json();
  };
  const login = await post("/web-api/auth/session/v2/verifySession", {
    gi: "24", pf: "2", btt: "2", otk: "local", tk: "null", l: "zh",
  });
  const form = { atk: login.dt.tk, pf: "2", btt: "2", wk: "0_C", gid: "24" };
  const api = "/game-api/win-win-won/v2/";
  assert.equal(login.dt.geu, api.slice(1, -3));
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
  const { bs } = (await post(proxy + "BetSummary/Get", form)).dt;
  assert.equal(bs.bc, 2);
  assert.equal(bs.btba, 2);
  assert.equal(bs.btwla, -2);
});
