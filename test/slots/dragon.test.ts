import assert from "node:assert/strict";
import test from "node:test";
import { MemoryStore } from "../../cache/slots/memoryStore";
import { DemoWallet } from "../../cache/slots/session";
import { generateRound } from "../../slots/src/core/round";
import { config } from "../../slots/src/games/jlsb_1695365/config";
import { Logic } from "../../slots/src/games/jlsb_1695365/logic";
import { FortuneDragonBetRequest, SlotCommonResponse } from "../../slots/src/proto/1695365";
import { SlotsRpcDev } from "../../slots/src/rpc/dev";
import { Rounds } from "../../slots/src/session/rounds";

const request = FortuneDragonBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, btt: 2, wk: "0_C" });
const decode = (state: SlotCommonResponse) => SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(state));

// 每列首格取抽样上界，前两列末格刻意不同于下一列首格；只有上排三枚铜钱中奖。
for (const { dragon, draws, mt, ms, mi, gm } of [
  { dragon: false, draws: [0, 1], mt: [10], ms: [true], mi: [0], gm: 10 },
  { dragon: false, draws: [1, 0.5, 1], mt: [5, 10], ms: [false, false], mi: [], gm: 1 },
  { dragon: true, draws: [0, 1, 0, 0.5], mt: [10, 2, 5], ms: [true, true, true], mi: [0, 1, 2], gm: 17 },
  { dragon: true, draws: [1, 0.5, 1, 0, 0], mt: [5, 10, 2, 2], ms: [false, true, true, false], mi: [1, 2], gm: 12 },
]) {
  test(`金龙送宝：独立停轴及 ${mt.length} 格倍数窗口的 Spin 编码和派彩`, () => {
    const game = new Logic();
    const initial = game.gameInfo(10_000);
    const paid = game.accept(request, initial);
    const reels = dragon ? config.reels.dragon : config.reels.base;
    const board = [1, 0, 1, 1, reels[1].stops[0], 1, 1, 1, 1];
    let step = 0;
    const { state, payout } = paid.draw("1", 10_000 - paid.debit, (max) => {
      const index = step++;
      if (index === 0) return dragon ? 0 : max - 1;
      if (index <= board.length) {
        const value = board[index - 1];
        return value === 1 ? max - 1 : value;
      }
      const fraction = draws[index - board.length - 1] ?? 1;
      return fraction === 1 ? max - 1 : Math.floor(fraction * max);
    });
    const spin = decode(state);
    assert.deepEqual(spin.rl, [7, 0, 0, 7, 2, 2, 7, 7, 7]);
    assert.deepEqual({ ...spin.mf }, { mt, ms, mi });
    assert.equal(spin.gm, gm);
    assert.equal(spin.nst, dragon ? config.free : config.base);
    assert.equal(payout, 120 * gm);
    assert.equal(spin.tw, payout / 100);
    assert.deepEqual(decode(game.gameInfo(10_000 - paid.debit + payout, state)).rl, spin.rl);
  });
}

test("金龙送宝：触发把和七把财富旋转取最大停轴，整局可编码且只扣一次", () => {
  const game = new Logic();
  let sid = 0;
  let trigger = true;
  const plan = generateRound(game, request, game.gameInfo(10_000), 10_000, 1, () => String(++sid), (max) => {
    if (!trigger) return max - 1;
    trigger = false;
    return 0;
  });
  assert.equal(plan.spins.length, 8);
  assert.equal(plan.debit, 300);
  assert.equal(plan.reserve, 7 * 12_000);
  for (const [i, turn] of plan.spins.entries()) {
    const spin = decode(turn.state);
    assert.equal(spin.psid, "1");
    assert.equal(spin.tb, i ? 0 : 3);
    assert.deepEqual(spin.rl, Array(9).fill(7));
    assert.deepEqual(spin.mf?.mt, [10, 10, 10, 10]);
    assert.equal(spin.gm, 20);
    assert.equal(spin.tw, 120);
    assert.equal(spin.fs?.s, 7 - i);
  }
});

test("金龙送宝：旧快照的连续空格只修复重连展示，保留原局和原奖，下一把按真实 sid 扣一次", async t => {
  const wallet = new DemoWallet();
  const rpc = new SlotsRpcDev(wallet);
  const { atk } = wallet.open(config.id)!;
  const getUser = () => rpc.getUser(atk, config.id);
  const user = await getUser();
  const store = new MemoryStore();
  t.after(() => store.close());
  let step = 0;
  const rounds = new Rounds<FortuneDragonBetRequest, SlotCommonResponse>({
    rpc, store, log: console, paidEnabled: true,
    random: max => step++ === 1 ? 0 : max - 1,
  }, new Logic());
  const paid = await rounds.play(user, request);
  assert.deepEqual(paid.rl, [0, 0, 0, 7, 7, 7, 7, 7, 7]);
  assert.equal(paid.tw, 6);
  const settled = await getUser();
  const query = { ...user, page: 1, size: 10, from: 0, to: Number.MAX_SAFE_INTEGER };
  const [record] = await rpc.history(query);
  const original = structuredClone(record);
  // 仅把本次已结算快照改成旧版 JSON 形状，不改钱包和已落账历史。
  const key = JSON.stringify([user.agentId, user.userId, user.currencyType, user.gameId]);
  const damaged = await store.locked(key, async (raw, save) => {
    const snapshot = JSON.parse(raw!);
    snapshot.last.rl.fill(null, 0, 3);
    snapshot.last.hashr = paid.hashr.replaceAll("0;7;7#", "undefined;7;7#");
    snapshot.last.mf.mt = [3, 0];
    const value = JSON.stringify(snapshot);
    await save(value);
    return value;
  });
  const info = decode(await rounds.play(settled, undefined, { settleActive: true }));
  assert.equal(info.sid, paid.sid);
  assert.equal(info.psid, paid.psid);
  assert.deepEqual(info.rl, paid.rl);
  assert.deepEqual(info.mf?.mt, [3, 0]);
  assert.equal(info.hashr, JSON.parse(damaged).last.hashr);
  assert.equal(info.gm, paid.gm);
  assert.deepEqual(info.wp, decode(paid).wp);
  assert.deepEqual(info.lw, paid.lw);
  assert.equal(info.tw, paid.tw);
  assert.equal(info.aw, paid.aw);
  assert.equal(info.tb, paid.tb);
  assert.equal(info.bl, settled.cents / 100);
  assert.equal(await store.locked(key, async raw => raw), damaged);
  assert.equal((await getUser()).cents, settled.cents);
  const nextRequest = { ...request, id: info.sid };
  const next = decode(await rounds.play(settled, nextRequest));
  assert.notEqual(next.sid, paid.sid);
  assert.deepEqual(next.rl, Array(9).fill(7));
  assert.equal(next.tb, 3);
  assert.equal((await rounds.play(await getUser(), nextRequest)).sid, next.sid);
  const history = await rpc.history(query);
  assert.equal(history.length, 2);
  assert.deepEqual(history[1], original);
  assert.equal((await getUser()).cents, settled.cents - 300 + Math.round(next.tw * 100));
});
