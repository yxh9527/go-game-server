import assert from "node:assert/strict";
import test from "node:test";
import { MemoryStore } from "../../cache/slots/memoryStore";
import { DemoWallet } from "../../cache/slots/session";
import { SlotsRpcDev } from "../../slots/src/rpc/dev";
import { Logic } from "../../slots/src/games/sxlm_48/logic";
import { DoubleFortuneBetRequest, type SlotCommonResponse } from "../../slots/src/proto/48";
import type { SlotBet } from "../../slots/src/rpc/types";
import { Rounds } from "../../slots/src/session/rounds";
import { createRedisStore } from "../../slots/src/session/redisStore";
import { temporaryRedis } from "../fixtures/temporary-redis";

const request = (id = "0") =>
  DoubleFortuneBetRequest.create({
    id,
    cs: 0.3,
    ml: 2,
    pf: 2,
    btt: 2,
    wk: "0_C",
    atk: "not-for-storage",
  });
const log = {
  ...console,
  info() {},
  warn() {},
  error(...args: unknown[]) {
    assert.fail(String(args));
  },
};
const miss = [3, 3, 3, 5, 5, 5, 7, 7, 7, 9, 9, 9, 11, 11, 11];
class Boards extends Logic {
  paid = 0;
  free = 0;
  triggers = Infinity;
  protected override genSymbol(free: boolean) {
    if (free) {
      this.free++;
      return Array<number>(15).fill(3);
    }
    if (++this.paid > this.triggers) return miss;
    const trigger = [...miss];
    trigger[3] = trigger[6] = trigger[9] = 2;
    return trigger;
  }
}

async function setup(pool?: number) {
  const wallet = new DemoWallet(pool);
  const rpc = new SlotsRpcDev(wallet);
  const { atk } = wallet.open()!;
  const getUser = () => rpc.getUser(atk, 48);
  const user = await getUser();
  const store = new MemoryStore();
  const game = new Boards();
  const clock = { at: 12345678 };
  const runtime = { rpc, store, log, paidEnabled: true, now: () => clock.at };
  const create = (logic: Logic) =>
    new Rounds<DoubleFortuneBetRequest, SlotCommonResponse>(runtime, logic);
  const rounds = create(game);
  const history = () =>
    rpc.history({ ...user, page: 1, size: 50, from: 0, to: Number.MAX_SAFE_INTEGER });
  const calls: SlotBet[] = [];
  const pay = rpc.doSlotbet.bind(rpc);
  rpc.doSlotbet = async (bet) => {
    calls.push(bet);
    return pay(bet);
  };
  return { wallet, rpc, store, user, getUser, runtime, rounds, clock, history, calls, game, create };
}

test("one debit precomputes all free turns; new handlers resume without drawing or exposing future records", async () => {
  const { rpc, rounds, game, create, user, getUser, history, calls, store } = await setup();
  const [first, retry] = await Promise.all([
    rounds.play(user, request()),
    rounds.play(user, request()),
  ]);
  assert.equal(first.sid, retry.sid);
  assert.equal(first.nst, 2);
  assert.equal(game.paid, 1);
  assert.equal(game.free, 16);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].debit, 1800);
  assert.equal(calls[0].record.bd.length, 1);
  assert.ok(calls[0].reserve > 0);
  assert.deepEqual(await history(), []);
  const restored = new Boards();
  const next = create(restored);
  await assert.rejects(next.play(user, { ...request(first.sid), ml: 3 }), /FREE_STAKE_LOCKED/);
  await assert.rejects(next.play(user, request("99")), /STALE_SPIN/);
  let last = first;
  for (let i = 1; i <= 8; i++) {
    const input = request(last.sid);
    last = await next.play(await getUser(), input);
    assert.equal(last.tb, 0);
    assert.equal(last.psid, first.sid);
    assert.equal(last.fstc[2], i);
    assert.equal((await next.play(await getUser(), input)).sid, last.sid);
    assert.equal((await next.play(await getUser())).ci!.bl, last.bl);
  }
  assert.equal(restored.free, 0);
  assert.equal(last.nst, 1);
  assert.deepEqual(
    calls.map((x) => x.phase),
    ["paid", "settle"],
  );
  assert.equal(calls[0].reserve, calls[1].payout);
  assert.equal((await getUser()).cents, user.cents - 1800 + calls[0].payout + calls[1].payout);
  const summary = await rpc.summary({
    ...user,
    page: 2,
    size: 1,
    from: 0,
    to: Number.MAX_SAFE_INTEGER,
  });
  assert.equal(summary.count, 9);
  assert.equal(summary.debit, 1800);
  assert.equal(summary.payout, Math.round(last.aw * 100));
  assert.equal(summary.lastId, last.sid);
  const [record] = await history();
  assert.equal(record.gtwa, last.aw);
  assert.equal(record.bd.length, 9);
  assert.equal(record.bd.at(-1)!.tid, last.sid);
  assert.deepEqual(await store.due(Number.MAX_SAFE_INTEGER, 1), []);
  await store.close();
});

test("insufficient balance before a paid spin rejects without a draw or wallet call", async (t) => {
  const { wallet, user, getUser, game, rounds, calls, history, store } = await setup();
  t.after(() => store.close());
  wallet.player(user).user.cents = 1799;
  await assert.rejects(rounds.play(await getUser(), request()), { message: "INSUFFICIENT_BALANCE" });
  assert.equal(game.paid, 0);
  assert.equal(calls.length, 0);
  assert.equal((await getUser()).cents, 1799);
  assert.deepEqual(await history(), []);
});

test("balance lost after precheck rejects once and restores the previous round without a pending debit", async (t) => {
  const { wallet, user, getUser, game, rounds, calls, history, store } = await setup();
  t.after(() => store.close());
  game.triggers = 0;
  const first = await rounds.play(user, request());
  const beforeDebit = await getUser();
  wallet.player(user).user.cents = 1799;
  await assert.rejects(rounds.play(beforeDebit, request(first.sid)), {
    message: "INSUFFICIENT_BALANCE",
  });
  assert.equal(calls.length, 2); // 上一局成功一次，本局拒付一次。
  assert.equal(game.paid, 2);
  assert.deepEqual(await store.due(Number.MAX_SAFE_INTEGER, 1), []);
  assert.equal((await rounds.play(await getUser())).sid, first.sid);
  assert.equal((await getUser()).cents, 1799);
  assert.deepEqual((await history()).map((record) => record.tid), [first.sid]);
});

test("pool covers the entire chain, succeeds on retry 50 and rejects a 51st retry without charging", async () => {
  for (const denied of [50, 51]) {
    const { user, getUser, game, rounds, calls, history, store } = await setup(0);
    game.triggers = denied;
    const start = rounds.play(user, request());
    if (denied === 50) {
      assert.equal((await start).nst, 1);
      assert.equal((await getUser()).cents, user.cents - 1800);
      assert.equal((await history())[0].tid, calls[50].roundId);
    } else {
      await assert.rejects(start, /POOL_INSUFFICIENT/);
      assert.equal((await getUser()).cents, user.cents);
      assert.deepEqual(await history(), []);
    }
    assert.equal(calls.length, 51);
    assert.equal(new Set(calls.map((c) => c.roundId)).size, 51);
    assert.equal(game.free, denied * 16);
    assert.deepEqual(await store.due(Number.MAX_SAFE_INTEGER, 1), []);
    await store.close();
  }
});

test("fixed five-minute deadline survives reconnection and concurrent collection", async () => {
  const { user, rounds, game, calls, store, clock, history, create, getUser } = await setup();
  const first = await rounds.play(user, request());
  clock.at += 299999;
  const last = await rounds.play(user, request(first.sid));
  await rounds.sweep();
  assert.deepEqual(await history(), []);
  clock.at++;
  const other = create(new Logic());
  await Promise.all([rounds.sweep(), other.sweep()]);
  const [record] = await history();
  assert.equal(record.bd.length, 9);
  assert.equal(record.bd[1].tid, last.sid);
  assert.equal(record.bd.at(-1)!.bt, clock.at);
  assert.equal(record.bd.at(-1)!.bl, (await getUser()).cents / 100);
  assert.equal((await other.play(await getUser())).nst, 1);
  assert.equal(game.free, 16);
  assert.equal(calls.length, 2);
  await store.close();
});

test("a lost paid or settlement receipt recovers the same transaction and never rerolls", async () => {
  const { rpc, rounds, game, user, getUser, store, clock, calls, history } = await setup();
  const pay = rpc.doSlotbet.bind(rpc);
  rpc.doSlotbet = async (bet) => {
    await pay(bet);
    throw new Error("deadline");
  };
  await assert.rejects(rounds.play(user, request()), /deadline/);
  const first = await rounds.play(await getUser(), request());
  assert.equal(first.sid, calls[0].roundId);
  clock.at += 300000;
  await assert.rejects(rounds.play(user), /deadline/);
  clock.at += 5000;
  await rounds.sweep();
  assert.equal((await history()).length, 1);
  assert.equal(game.paid, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(await store.due(Number.MAX_SAFE_INTEGER, 1), []);
  await store.close();
});

test("two Redis-backed services consume the same paid plan and settle once after process replacement", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const config = { redis: { host: [`127.0.0.1:${redis.options.port}`] } };
  const { runtime, user, game, history, calls, clock } = await setup();
  const a = await createRedisStore(config, log);
  t.after(() => a.close());
  const b = await createRedisStore(config, log);
  t.after(() => b.close());
  const service = (store: typeof a) =>
    new Rounds<DoubleFortuneBetRequest, SlotCommonResponse>({ ...runtime, store }, game);
  const [x, y] = await Promise.all([
    service(a).play(user, request()),
    service(b).play(user, request()),
  ]);
  assert.equal(x.sid, y.sid);
  const [key] = await b.due(Number.MAX_SAFE_INTEGER, 1);
  await b.locked(key, async (raw) => {
    assert.ok(raw && !raw.includes("not-for-storage"));
    assert.equal(JSON.parse(raw).spins.length, 9);
  });
  await a.close();
  clock.at += 300000;
  await service(b).sweep();
  assert.equal(calls.length, 2);
  assert.equal((await history())[0].bd.length, 9);
});
