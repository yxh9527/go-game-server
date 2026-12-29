import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { MemoryStore } from "../../cache/slots/memoryStore";
import { DemoWallet } from "../../cache/slots/session";
import { decodeSlotWire, encodeSlotWire, wirePosRaw } from "../../slots/src/core/pgEncryption";
import type { Plan } from "../../slots/src/core/round";
import { Logic as Queen } from "../../slots/src/games/sjnw_84/logic";
import { Logic as Soccer } from "../../slots/src/games/slzq_67/logic";
import { Logic as Genie } from "../../slots/src/games/aldsd_85/logic";
import { createHttpHandlers } from "../../slots/src/http/handler";
import { ShaolinSoccerBetRequest as Bet67, SlotCommonResponse as State67, SlotGameInfoRequest as Info67 } from "../../slots/src/proto/67";
import { DragonHatchBetRequest as Bet84, SlotGameInfoResponse as State84, SlotGameInfoRequest as Info84 } from "../../slots/src/proto/84";
import { GeniesWishesBetRequest as Bet85, SlotCommonResponse as State85, SlotGameInfoRequest as Info85 } from "../../slots/src/proto/85";
import { SlotsRpcDev } from "../../slots/src/rpc/dev";
import type { SlotBet } from "../../slots/src/rpc/types";
import { Rounds } from "../../slots/src/session/rounds";

const stake = { id: "0", cs: 0.3, ml: 2, btt: 2, pf: 2, wk: "0_C" };
const games = [
  { id: 67, seed: 1802280599, slug: "shaolin-soccer", endpoint: "Spin/Free/PlayerSelection", pick: 5, trigger: 31, Info: Info67, State: State67 },
  { id: 84, seed: 3456386217, slug: "queen-bounty", endpoint: "Spin/Bonus", pick: 2, trigger: 3, Info: Info84, State: State84 },
  { id: 85, seed: 1365898916, slug: "genies-wishes", endpoint: "Spin", pick: 1, trigger: 3, Info: Info85, State: State85 },
] as const;

/** 每个场景独享时钟、钱包和存储，切换处理器时不更换玩家或重抽。 */
async function setup({ id, seed }: { id: number; seed: number }) {
  const wallet = new DemoWallet();
  const { atk } = wallet.open(id)!;
  const rpc = new SlotsRpcDev(wallet);
  const user = await rpc.getUser(atk, id);
  const store = new MemoryStore();
  const clock = { at: 12345678 };
  const calls: SlotBet[] = [];
  const pay = rpc.doSlotbet.bind(rpc);
  rpc.doSlotbet = async (bet) => {
    calls.push(bet);
    return pay(bet);
  };
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 4294967296);
  };
  const runtime = { rpc, store, log: console, paidEnabled: true, now: () => clock.at, random };
  const history = () => rpc.history({ ...user, page: 1, size: 50, from: 0, to: Number.MAX_SAFE_INTEGER });
  const candidate = async () => {
    const [key] = await store.due(Number.MAX_SAFE_INTEGER, 1);
    return store.locked(key, async (raw) => {
      assert.ok(raw && !raw.includes(atk));
      return JSON.parse(raw) as Plan<State67 | State84 | State85>;
    });
  };
  return { runtime, wallet, atk, user, store, calls, clock, history, candidate };
}

for (const game of games) {
  test(`${game.id} 原版 v4 选择端点锁定选项、幂等重发并只结清所选路径`, async (t) => {
    const { runtime, atk, user, store, calls, history, candidate } = await setup(game);
    const messages: string[] = [];
    const log = { ...runtime.log, info: (tag: string, line: string) => {
      if (tag === "slots proto" || tag === "slots protocol request") messages.push(line);
    } };
    const app = await createHttpHandlers({ dev: false, log, services: runtime });
    const server = app.listen(0, "127.0.0.1");
    t.after(async () => {
      server.close();
      await store.close();
    });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/game-api/${game.slug}/v4/`;
    const pos = wirePosRaw(game.id);
    const send = async (path: string, id: string, option = 0, marker = 71, ml = stake.ml) => {
      const fields = { ...stake, id, atk, ml };
      const plain = path === "GameInfo/Get" ? game.Info.toBinary(game.Info.create(fields))
        : game.id === 67 ? Bet67.toBinary(Bet67.create({ ...fields, ps: option }))
        : game.id === 84 ? Bet84.toBinary(Bet84.create({ ...fields, pft: option }))
        : Bet85.toBinary(Bet85.create({ ...fields, uft: option }));
      const response = await fetch(base + path, {
        method: "POST", headers: { "content-type": "application/octet-stream" },
        body: Buffer.from(encodeSlotWire(plain, marker, pos)),
      });
      if (!response.ok) {
        assert.equal(response.status, 400);
        throw new Error((await response.json()).err.cd);
      }
      const decoded = decodeSlotWire(new Uint8Array(await response.arrayBuffer()), pos);
      assert.equal(decoded.marker, marker);
      return game.State.fromBinary(decoded.plain, { readUnknownField: "throw" });
    };
    const info = () => send("GameInfo/Get", "0");
    if (game.endpoint !== "Spin") {
      await assert.rejects(send(game.endpoint, "0", game.pick), /INVALID_SPIN_STATE/);
      assert.equal(calls.length, 0);
    }
    const first = await send("Spin", "0");
    const plan = await candidate();
    assert.ok(plan.choice);
    const branches = Object.values(plan.choice.branches);
    assert.equal(branches.length, game.id === 67 ? 5 : 3);
    const common = plan.spins.slice(1).reduce((sum, turn) => sum + turn.payout, 0);
    const maximum = Math.max(...branches.map((branch) => branch.spins.reduce((sum, turn) => sum + turn.payout, 0)));
    assert.equal(calls[0].reserve, common + maximum);
    assert.equal(calls[0].complete, false);
    assert.equal(calls[0].record.bd.length, 1);
    runtime.random = () => assert.fail("扣款后不允许重抽");
    let trigger = first;
    for (const turn of plan.spins.slice(1)) {
      assert.equal((await info()).sid, trigger.sid);
      trigger = await send("Spin", trigger.sid);
      assert.equal(trigger.sid, turn.state.sid);
    }
    assert.equal(trigger.nst, game.trigger);
    assert.equal((await info()).sid, trigger.sid);
    assert.deepEqual(await history(), []);
    if (game.endpoint !== "Spin") await assert.rejects(send("Spin", trigger.sid), /INVALID_SPIN_STATE/);
    await assert.rejects(send(game.endpoint, trigger.sid, 9), /INVALID_(PLAYER_SELECTION|SELECTION|CHOICE)/);
    await assert.rejects(send(game.endpoint, trigger.sid, game.pick, 71, 3), /FREE_STAKE_LOCKED/);
    const [selected, retry] = await Promise.all([71, 83].map((marker) => send(game.endpoint, trigger.sid, game.pick, marker)));
    assert.deepEqual(retry, selected);
    assert.equal(selected.st, game.trigger);
    assert.equal(selected.tb, 0);
    assert.equal("ss" in selected ? selected.ss : selected.fs?.ft, game.pick);
    const branch = plan.choice.branches[game.pick];
    assert.equal(selected.sid, branch.spins[0].state.sid);
    const details = messages.map(line => JSON.parse(line));
    const selectedLog = details.find(item => item.response?.sid === selected.sid);
    assert.equal(selectedLog.response.st, game.trigger);
    assert.equal(selectedLog.response.nst, selected.nst);
    assert.deepEqual(selectedLog.response.rl, selected.rl);
    const field = game.id === 67 ? "ps" : game.id === 84 ? "pft" : "uft";
    assert.equal(selectedLog.request[field], game.pick);
    assert.ok(details.some(item => item.requestId === selectedLog.requestId && !item.response));
    assert.ok(details.some(item => item.request[field] === 9 && item.response?.err?.cd.startsWith("INVALID_")));
    assert.ok(messages.every(line => !line.includes(atk)));
    assert.equal((await info()).sid, selected.sid);
    assert.equal((await candidate()).choice, undefined);
    await assert.rejects(send(game.endpoint, trigger.sid, game.id === 67 ? 2 : 0), /STALE_SPIN/);
    assert.equal(calls.length, 1);
    let last = selected;
    for (const turn of branch.spins.slice(1)) {
      const id = last.sid;
      last = await send("Spin", id);
      assert.equal(last.psid, first.sid);
      assert.equal(last.sid, turn.state.sid);
      assert.equal(last.tb, 0);
      if (last.nst === 1) assert.equal((await send("Spin", id)).sid, last.sid);
    }
    assert.equal(last.nst, 1);
    assert.deepEqual(calls.map((bet) => bet.phase), ["paid", "settle"]);
    assert.equal(calls[1].payout, common + branch.payout);
    assert.equal(calls[1].refund, maximum - branch.payout);
    const [record] = await history();
    assert.deepEqual(record.ge, [1, 2, 11]);
    assert.deepEqual(record.bd.map((row) => row.tid), [...plan.spins, ...branch.spins].map((turn) => turn.state.sid));
    assert.equal((await runtime.rpc.getUser(atk, game.id)).cents, user.cents - calls[0].debit + calls[0].payout + calls[1].payout);
    assert.deepEqual(await store.due(Number.MAX_SAFE_INTEGER, 1), []);
  });
}

test("67 超时按预抽球员自动选择，切版和迟到请求不换支，五分钟释放剩余预占", async (t) => {
  const { runtime, user, store, calls, clock, history, candidate, wallet } = await setup(games[0]);
  t.after(() => store.close());
  const create = () => new Rounds<Bet67, State67>(runtime, new Soccer(), 67, State67);
  const before = clock.at;
  wallet.player(user).user.cents += 123;
  const first = await create().play(user, Bet67.create(stake));
  const plan = await candidate();
  const choice = plan.choice!;
  const branch = choice.branches[choice.automatic];
  runtime.random = () => assert.fail("恢复时不得重抽");
  clock.at += 29_999;
  assert.equal((await create().play(user, undefined, { settleActive: true })).sid, first.sid);
  assert.deepEqual(await store.due(clock.at, 1), []);
  clock.at++;
  await Promise.all([create().sweep(), create().sweep()]);
  const automatic = await create().play(user);
  assert.equal(automatic.sid, branch.spins[0].state.sid);
  assert.equal(automatic.ias, true);
  assert.equal(automatic.ss, choice.automatic);
  assert.equal(automatic.bl, first.bl);
  const late = Bet67.create({ ...stake, id: first.sid, ps: choice.automatic === 2 ? 6 : 2 });
  assert.equal((await create().play(user, late)).sid, automatic.sid);
  assert.equal(calls.length, 1);
  clock.at = before + 300_000;
  await create().sweep();
  const [record] = await history();
  assert.equal(record.bd[1].bt, before + 30_000);
  assert.equal(record.bd.at(-1)!.tid, branch.spins.at(-1)!.state.sid);
  assert.equal(record.bd.at(-1)!.bl, wallet.player(user).user.cents / 100);
  assert.equal(calls[1].refund + calls[1].payout, calls[0].reserve);
  assert.equal(wallet.player(user).reserved, undefined);
});

test("84 从消除结束时开始计时，未展示触发盘也能在整局截止时自动结清", async (t) => {
  class Cascades extends Queen {
    private readonly boards = [
      [8,2,1,4, 8,0,6,7, 8,2,5,8, 8,3,1,5, 8,6,7,1],
      [6,2,3,4, 7,0,6,7, 5,2,5,8, 8,3,4,5, 8,6,7,8],
    ];
    protected override genSymbol() {
      return this.boards.shift() ?? [1,2,2,2, 1,3,3,3, 1,4,4,4, 1,5,5,5, 1,6,6,6];
    }
  }
  for (const offline of [false, true]) {
    const { runtime, user, store, clock, history, calls } = await setup(games[1]);
    t.after(() => store.close());
    const rounds = new Rounds<Bet84, State84>(runtime, new Cascades(), 84, State84);
    const start = clock.at;
    const first = await rounds.play(user, Bet84.create(stake));
    assert.equal(first.nst, 4);
    clock.at += 45_000;
    await rounds.sweep();
    if (!offline) {
      const step = await rounds.play(user, Bet84.create({ ...stake, id: first.sid }));
      const trigger = await rounds.play(user, Bet84.create({ ...stake, id: step.sid }));
      assert.equal(trigger.nst, 3);
      clock.at += 29_999;
      const selected = await rounds.play(user, Bet84.create({ ...stake, id: trigger.sid, pft: 0 }), { choice: true });
      assert.equal(selected.fs?.ft, 0);
      assert.equal(selected.fs?.s, 20);
    }
    assert.equal(calls.length, 1);
    clock.at = start + 300_000;
    await rounds.sweep();
    const [record] = await history();
    assert.deepEqual(record.ge, [1, 2, 11]);
    assert.equal(record.bd[3].bt, offline ? clock.at : start + 74_999);
    assert.equal(calls[1].payout, 360);
    assert.equal(calls[1].refund, 0);
  }
});

test("85 未选分支末把不能编码时不保存资金意图、不扣款，保留原始编码异常", async (t) => {
  class InvalidBranch extends Genie {
    override planRound(...args: Parameters<Genie["planRound"]>) {
      const plan = super.planRound(...args);
      plan.choice!.branches[2].spins.at(-1)!.state.ml = 2 ** 32;
      return plan;
    }
  }
  const { runtime, user, store, calls, wallet } = await setup(games[2]);
  t.after(() => store.close());
  const rounds = new Rounds<Bet85, State85>(runtime, new InvalidBranch(), 85, State85);
  await assert.rejects(rounds.play(user, Bet85.create(stake)), /invalid int 32: 4294967296/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await store.due(Number.MAX_SAFE_INTEGER, 1), []);
  assert.equal(wallet.player(user).user.cents, user.cents);
});
