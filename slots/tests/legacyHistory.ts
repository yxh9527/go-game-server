import assert from "node:assert/strict";
import { assertExact } from "./assertExact";

export interface LegacySpin {
  sid: string; psid: string; st: number; nst: number; tb: number; tw: number; aw: number; bl: number;
  cwc: number; pcwc: number; bn?: number;
  fs?: { s: number; ts: number; m: number } | null;
}
export interface BetGroup { tid: string; bd: { tid: string; gd: LegacySpin }[] }
export interface LegacyExchange { seq: number; id?: string; si?: LegacySpin }

/** 按发起次序核对同一请求的前驱和实际回包；GameInfo 是入场基线，不是一次下注。 */
export function checkLegacyHistory(game: string, exchanges: LegacyExchange[], groups: BetGroup[]) {
  const history = new Map<string, LegacySpin>();
  for (const group of groups) for (const row of group.bd) {
    assert.equal(row.gd.psid, group.tid, `${game} sid=${row.tid} 所属局`);
    assert.equal(row.gd.sid, row.tid, `${game} sid=${row.tid} 历史编号`);
    assert.ok(!history.has(row.tid), `${game} sid=${row.tid} 历史重复`);
    history.set(row.tid, row.gd);
  }
  const spins = new Map<string, LegacyExchange>();
  let current: LegacySpin | undefined;
  let retries = 0;
  for (const [i, exchange] of exchanges.entries()) {
    const { seq, id, si } = exchange;
    const label = `${game} seq=${seq} sid=${si?.sid}`;
    assert.equal(seq, i + 1, `${label} 请求序号`);
    assert.ok(si, `${label} 缺少响应`);
    if (id === undefined) {
      current = si;
      continue;
    }
    assert.ok(id && current, `${label} 缺少请求前驱或 GameInfo`);
    const original = spins.get(si.sid);
    if (original) {
      assert.equal(id, original.id, `${label} 重发前驱`);
      assert.equal(si.sid, current.sid, `${label} 过期重发`);
      assertExact(si, original.si, `${label} 重发结果`);
      retries++;
      continue;
    }
    assert.equal(id, current.sid, `${label} 请求前驱`);
    assert.equal(si.st, current.nst, `${label} 阶段`);
    assert.equal(si.psid, si.st === 1 ? si.sid : current.psid, `${label} 所属局`);
    spins.set(si.sid, exchange);
    current = si;
  }
  const missing: string[] = [], pending: string[] = [];
  for (const [sid, { si }] of spins) {
    const gd = history.get(sid);
    if (!gd) {
      const open = current && current.nst !== 1 && current.psid === si!.psid;
      (open ? pending : missing).push(sid);
      continue;
    }
    assertExact(gd, game === "24" ? { ...si, _VERS_: 1 } : si, `${game} sid=${sid} BetHistory 与实际 Spin`);
  }
  return { unique: spins.size, retries, rows: history.size, missing, pending };
}
