import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MemoryStore } from "../../cache/slots/memoryStore";
import { DemoWallet } from "../../cache/slots/session";
import { decodeSlotWire, encodeSlotWire, wirePosRaw } from "../../slots/src/core/pgEncryption";
import { config as config24 } from "../../slots/src/games/www_24/config";
import { config as config60 } from "../../slots/src/games/aeljl_60/config";
import { SHELL_GAMES } from "../../slots/src/http/games";
import { createHttpHandlers } from "../../slots/src/http/handler";
import { SlotsRpcDev } from "../../slots/src/rpc/dev";
import { assertExact } from "../../slots/tests/assertExact";
import { checkLegacyHistory, type LegacyExchange } from "../../slots/tests/legacyHistory";

const privateKey = /^(?:history|freeAt|dragonAt|round|finalEvent|roundEvents|eventsSeen|cascadeEvents|reelSet|stackedEnd|choice|selected|branches|rollback|automatic)$/;

function checkPublic(value: unknown, path: string) {
  if (!value || typeof value !== "object") return;
  for (const [field, item] of Object.entries(value)) {
    assert.doesNotMatch(field, privateKey, `${path}.${field}`);
    checkPublic(item, `${path}.${field}`);
  }
}

test("全部电子游戏：客户端交易、重进和历史不包含未来步骤或服务端快照", async t => {
  const wallet = new DemoWallet();
  const store = new MemoryStore();
  const rpc = new SlotsRpcDev(wallet);
  const log = { ...console, info() {}, debug() {} };
  let seed = 0;
  const random = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * max / 4294967296);
  };
  const app = await createHttpHandlers({ dev: false, log, services: { store, rpc, log, random, paidEnabled: true } });
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    server.close();
    await store.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  for (const { id, slug } of SHELL_GAMES) {
    await t.test(`${id} ${slug}`, async () => {
      // 选项局及免费局使用已验证的触发序列，所有候选由正式玩法生成。
      seed = ({ 60: 622, 67: 1802280599, 84: 3456386217, 85: 1365898916 })[id] ?? id;
      const { atk } = wallet.open(id)!;
      const form = { gid: String(id), atk, btt: "2", pf: "2", wk: "0_C" };
      const legacy = id === 24 ? config24 : id === 60 ? config60 : undefined;
      const api = `${origin}/game-api/${slug}/${legacy ? "v2" : "v4"}/`;
      // 从运行时目录选择原始客户端 codec，新增游戏无需在测试里再维护一份编号表。
      const proto = legacy ? undefined : await import(`../../slots/src/proto/${id}.ts`);
      const pos = wirePosRaw(id);
      const bet = proto && proto[Object.keys(proto).find(name => name.endsWith("BetRequest") && !name.startsWith("QA"))!];
      const codec = proto && (proto.SlotCommonResponse ?? proto.SlotGameInfoResponse);
      async function send(endpoint: string, prior?: string, option?: Record<string, number>) {
        const req = prior ? bet : proto?.SlotGameInfoRequest;
        const encoded = legacy ? undefined : encodeSlotWire(req.toBinary(req.create({
          ...form, btt: 2, pf: 2, ...(prior && { id: prior, cs: 0.3, ml: 2, ...option }),
        })), 47, pos);
        const response = await fetch(api + endpoint, {
          method: "POST",
          headers: legacy ? {} : { "content-type": "application/octet-stream" },
          body: legacy ? new URLSearchParams({ ...form, ...(prior && { id: prior, cs: "0.3", ml: "2", bn: "1" }) }) : Buffer.from(encoded!),
        });
        assert.equal(response.status, 200, `${id} ${endpoint}`);
        if (legacy) {
          const data = await response.json();
          checkPublic(data, endpoint);
          const si = prior ? data.dt.si : data.dt.ls.si;
          // 不只检查内层盘面。GameInfo 的钱包、配置和上局结构不能与 Spin 信封混用。
          const expected = prior ? { si } : {
            bl: si.bl, cc: "PGC", cs: legacy.coinCents.map(cents => cents / 100),
            ml: legacy.levels, mxl: legacy.baseBet, fbbm: 0, wt: legacy.thresholds,
            ls: { si }, inwe: false,
          };
          assertExact(data, { dt: expected, err: null }, `${id} ${endpoint} sid=${si.sid} 完整响应`);
          return si;
        }
        const { plain } = decodeSlotWire(new Uint8Array(await response.arrayBuffer()), pos);
        const data = codec.fromBinary(plain, { readUnknownField: "throw" });
        checkPublic(data, endpoint);
        return data;
      }
      const start = await send("GameInfo/Get");
      if (legacy) {
        const file = `init_${id}.json`;
        const initial = JSON.parse(readFileSync(new URL(`../../slots/testData/${file}`, import.meta.url), "utf8"));
        assertExact(start, initial, `${file} sid=0 GameInfo`);
      }
      const first = await send("Spin", start.sid);
      const exchanges: LegacyExchange[] = legacy ? [{ seq: 1, si: start }, { seq: 2, id: start.sid, si: first }] : [];
      if (legacy && first.nst !== 1) {
        const coverage = checkLegacyHistory(String(id), exchanges, []);
        assert.deepEqual(coverage.pending, [first.sid]);
        assert.deepEqual(coverage.missing, []);
      }
      assert.ok(first.tb > 0);
      const ids = [first.sid];
      let current = first;
      while (current.nst !== 1) {
        assert.ok(ids.length < 2048, "未在整局上限内结束");
        if (id === 67 && current.nst === 31) current = await send("Spin/Free/PlayerSelection", current.sid, { ps: 5 });
        else if (id === 84 && current.nst === 3) current = await send("Spin/Bonus", current.sid, { pft: 2 });
        else if (id === 85 && current.nst === 3) current = await send("Spin", current.sid, { uft: 1 });
        else current = await send("Spin", current.sid);
        assert.equal(current.tb, 0);
        assert.equal(current.psid, first.sid);
        if (legacy) exchanges.push({ seq: exchanges.length + 1, id: ids.at(-1)!, si: current });
        ids.push(current.sid);
      }
      const resumed = await send("GameInfo/Get");
      assert.equal(resumed.sid, current.sid);
      if (legacy) assertExact(resumed, current, `${id} sid=${current.sid} 重进盘`);
      const [record] = wallet.player(await rpc.getUser(atk, id)).rounds;
      assert.deepEqual(record.bd.map(row => row.tid), ids);
      checkPublic(record, "已结算原始注单");
      const response = await fetch(`${origin}/web-api/game-proxy/v2/BetHistory/Get`, {
        method: "POST", body: new URLSearchParams(form),
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      checkPublic(body, "BetHistory");
      assertExact(body.dt.bh, [record], `${id} sid=${first.sid} BetHistory`);
      if (legacy) {
        exchanges.push({ seq: exchanges.length + 1, si: resumed });
        assert.deepEqual(checkLegacyHistory(String(id), exchanges, body.dt.bh), {
          unique: ids.length, retries: 0, rows: ids.length, pending: [], missing: [],
        });
      }
    });
  }
});
