import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { MemoryStore } from "../../cache/slots/memoryStore";
import { DemoWallet } from "../../cache/slots/session";
import type { RandomInt } from "../../slots/src/core/baseLogic";
import { Logic, type State } from "../../slots/src/games/aeljl_60/logic";
import { createHttpHandlers } from "../../slots/src/http/handler";
import { SlotsRpcDev } from "../../slots/src/rpc/dev";
import { Rounds } from "../../slots/src/session/rounds";

// 故障局 7081758627202356448 只固定原始停轴和消除前框。赔付、消除和后续补位由正式逻辑计算。
class StalledBoard extends Logic {
  protected override genSymbol(previous: State, random: RandomInt) {
    if (previous.nst !== 1) return super.genSymbol(previous, random);
    return {
      orl: [9, 7, 12, 11, 9, 12, 9, 9, 7, 8, 8, 8, 12, 9, 9, 9, 9, 9,
        8, 8, 8, 8, 10, 5, 9, 12, 12, 7, 7, 7, 10, 8, 12, 6, 8, 6],
      ebb: {
        1: { fp: 6, lp: 7, bt: 2, ls: 1 }, 2: { fp: 9, lp: 10, bt: 1, ls: 2 },
        3: { fp: 13, lp: 15, bt: 1, ls: 2 }, 4: { fp: 16, lp: 17, bt: 2, ls: 1 },
        5: { fp: 18, lp: 21, bt: 1, ls: 2 }, 6: { fp: 25, lp: 26, bt: 1, ls: 2 },
        7: { fp: 27, lp: 29, bt: 2, ls: 1 },
      },
      rs: null,
    };
  }
}

async function setup(t: TestContext, game: Logic, seed: number) {
  const wallet = new DemoWallet();
  const { atk } = wallet.open(60)!;
  const rpc = new SlotsRpcDev(wallet);
  const store = new MemoryStore();
  const clock = { now: 1_000_000 };
  const services = {
    rpc, store, paidEnabled: true, log: console, now: () => clock.now,
    random(max: number) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor(seed * max / 2 ** 32);
    },
  };
  const user = await rpc.getUser(atk, 60);
  const first = await new Rounds(services, game, 60).play(user, { id: "0", cs: 0.3, ml: 2 });
  services.random = () => assert.fail("恢复时不得重新开奖");
  // 模拟丢失当前页后由另一处理器从同一份持久化状态接手。
  const app = await createHttpHandlers({ log: console, dev: false, services });
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    server.close();
    await store.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const post = async (path: string, extra: Record<string, string> = {}) => {
    const body = new URLSearchParams({ atk, pf: "2", btt: "2", wk: "0_C", ...extra });
    const res = await fetch(`http://127.0.0.1:${address.port}/game-api/leprechaun-riches/v2/${path}`, { method: "POST", body });
    assert.equal(res.status, 200);
    return (await res.json()).dt;
  };
  const gameInfo = () => post("GameInfo/Get");
  const info = async () => (await gameInfo()).ls.si;
  const spin = async (id: string) => (await post("Spin", { id, cs: "0.3", ml: "2" })).si;
  return { first, clock, gameInfo, info, spin, player: wallet.player(user) };
}

test("爱尔兰精灵中奖 9.6 后断开，重进恢复原消除盘，续转和重发都不再扣款", async t => {
  const { first, gameInfo, info, spin, player } = await setup(t, new StalledBoard(), 578);
  assert.deepEqual([first.st, first.nst, first.tw, first.tb], [1, 4, 9.6, 12]);
  assert.deepEqual(first.ptbr, [0, 4, 6, 7, 16, 17]);
  const entry = await gameInfo();
  const restored = entry.ls.si;
  assert.equal(entry.bl, first.bl);
  assert.equal(entry.cc, "PGC");
  assert.deepEqual(restored, await spin("0"));
  assert.deepEqual(restored, await info());
  assert.equal(restored.sid, first.sid);
  assert.equal(restored.eb[3].ls, 1);
  assert.equal(restored.ebb[3].ls, 2);
  assert.ok(!("history" in restored) && !("ci" in restored));
  assert.equal(player.rounds.length, 0);
  const next = await spin(restored.sid);
  assert.deepEqual([next.st, next.psid, next.tb, next.blb], [4, first.sid, 0, restored.bl]);
  assert.deepEqual(await spin(first.sid), next);
  assert.deepEqual(await info(), next);
  let last = next;
  while (last.nst !== 1) last = await spin(last.sid);
  assert.equal(player.rounds.length, 1);
  assert.equal(player.rounds[0].gtba, 12);
  assert.equal(player.rounds[0].gtwa, last.aw);
  assert.equal(player.user.cents, Math.round(last.bl * 100));
  // 已结局后钱包有外部变动：Shell 按当前余额展示，历史和上次结果仍是原来的成交余额。
  player.user.cents += 123;
  const reopened = await gameInfo();
  assert.equal(reopened.bl, player.user.cents / 100);
  assert.deepEqual(reopened.ls.si, last);
  assert.equal(player.rounds[0].bd.at(-1)!.bl, last.bl);
});

test("爱尔兰精灵普通连消重进不续期，满五分钟只结清一次", async t => {
  const { first, clock, info, spin, player } = await setup(t, new StalledBoard(), 578);
  clock.now += 299_999;
  assert.equal((await info()).sid, first.sid);
  assert.equal(player.rounds.length, 0);
  clock.now++;
  const terminal = await info();
  assert.equal(terminal.nst, 1);
  assert.equal(terminal.psid, first.sid);
  assert.notEqual(terminal.sid, first.sid);
  assert.deepEqual(await spin(first.sid), terminal);
  assert.deepEqual(await info(), terminal);
  assert.equal(player.rounds.length, 1);
  assert.equal(player.rounds[0].gtba, 12);
});

test("爱尔兰精灵免费旋转与免费连消重进保留剩余次数和倍率", async t => {
  const { first, info, spin, player } = await setup(t, new Logic(), 622);
  assert.equal(first.nst, 21);
  let current = await info();
  assert.equal(current.sid, first.sid);
  assert.deepEqual(current.fs, first.fs);
  const stages = new Set<number>();
  while (current.nst !== 1) {
    stages.add(current.nst);
    const next = await spin(current.sid);
    assert.equal(next.tb, 0);
    assert.equal(next.st, current.nst);
    assert.equal(next.psid, first.sid);
    assert.deepEqual(await info(), next);
    current = next;
  }
  assert.deepEqual(stages, new Set([21, 22]));
  assert.equal(player.rounds.length, 1);
  assert.equal(player.rounds[0].gtba, 12);
  assert.equal(player.rounds[0].gtwa, current.aw);
});
