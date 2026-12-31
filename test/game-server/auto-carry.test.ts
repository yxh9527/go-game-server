import assert from "node:assert/strict";
import test from "node:test";
import { OP } from "../../game-server/src/games/holdem/op";
import { ZJH_OP, ZJH_SEND } from "../../game-server/src/games/zjh/messages";
import { PUSH, SEND } from "../../game-server/src/messages";
import { seatFinanceAuthority } from "../fixtures/seat-finance-authority";
import { setup } from "../fixtures/seat-handler";

type User = Awaited<ReturnType<typeof setup>>["users"][number];
async function toggle(user: User, carryType: number, carryCustom: number) {
  await user.send(2119, { carryType, carryCustom });
  const response = user.frames.at(-1);
  assert.equal(response.msgid, 3284);
  return response.payload;
}
const fold = (user: User, config: number) => config === 70
  ? user.send(SEND.DZPK_SEND_ACTION, { operation: OP.ABANDON })
  : user.send(ZJH_SEND.ACTION, { operation: ZJH_OP.FOLD });

for (const config of [70, 2501]) {
  for (const online of [false, true]) {
    test("minimum buy-in is replenished once after the actual fold result " + config + "/" + online, async () => {
      const authority = online ? seatFinanceAuthority() : undefined;
      const minimum = config === 70 ? 500 : 100;
      const { table, users, wallet, handler } = await setup(config, 2, true, authority, [], minimum / 100);
      const actor = users.find((u) => u.uid === table.hand.actorUid)!;
      const chair = table.members.find((m) => m.uid === actor.uid)!;
      const before = chair.point, balance = actor.session.wallet;
      const token = wallet.carryRecord(actor.session).token;
      assert.ok(before < minimum);
      actor.frames.length = 0;
      assert.deepEqual(await toggle(actor, 1, minimum), { code: 0, carryType: 1, carryCustom: minimum });
      await actor.send(SEND.SEND_CARRYIN);
      const panel = actor.frames.findLast((m) => m.msgid === PUSH.CARRYIN_RESULT).payload;
      assert.equal(panel.carryType, 1);
      assert.equal(panel.carryCustom, minimum);
      assert.equal(chair.point, before, "no top-up during play");
      await fold(actor, config);
      assert.equal(table.hand, null);
      await handler.tick();
      await handler.tick();
      assert.ok(table.members.includes(chair));
      assert.equal(chair.point, minimum);
      assert.equal(actor.session.wallet, balance);
      assert.equal(wallet.carryRecord(actor.session).token, token);
      assert.equal(wallet.carryRecord(actor.session).amount, minimum);
      const pushes = actor.frames.filter((m) => m.msgid === PUSH.CARRY_SCORE_RESULT);
      assert.equal(pushes.length, 1);
      assert.deepEqual(pushes[0].payload, {
        uid: actor.uid, state: 0, carryIn: minimum - before, carryBalance: minimum,
      });
      const result = actor.frames.findIndex((m) => m.msgid === (config === 70 ? 3432 : 3732));
      assert.ok(result >= 0 && result < actor.frames.indexOf(pushes[0]));
      assert.ok(!actor.frames.some((m) => m.msgid === PUSH.USER_STANDUP_ROOM && m.payload === actor.uid));
      const stat = table.roomFeatures.players.get(actor.uid);
      assert.equal(stat.totalPoint, minimum + minimum - before);
      assert.equal(stat.winLostScore, before - minimum);
      if (authority) {
        const step = authority.cashCalls.at(-1).steps;
        assert.deepEqual(step.map((s) => [s.kind, s.amount]), [["reserve", minimum - before]]);
        assert.equal(authority.account(actor.uid).balance, balance);
      }
    });
  }
}

test("the initial carry panel can enable, edit and disable the target in score units", async () => {
  const { connect, table } = await setup(70, 2, false);
  const user = await connect(88);
  await user.send(SEND.SEND_SITDOWN, { position: 3 });
  assert.equal((await toggle(user, 4, 600)).carryType, 0);
  assert.equal((await toggle(user, 1, 600)).carryType, 1);
  await user.send(SEND.SEND_CARRY_SCORE, { carryIn: 5 });
  assert.equal((await toggle(user, 4, 900)).carryType, 1);
  for (const invalid of [0, 499, 500.1, -1]) {
    assert.deepEqual(await toggle(user, 4, invalid), { code: 1, carryType: 1, carryCustom: 900 });
  }
  assert.equal((await toggle(user, 4, user.session.wallet + 1)).code, 2);
  await user.send(2119, { carryOutType: 0 });
  await user.send(SEND.SEND_CARRYIN);
  assert.equal(user.frames.at(-1).payload.carryType, 1);
  assert.equal((await toggle(user, 0, 0)).carryType, 0);
  await user.send(SEND.SEND_CARRYIN);
  const panel = user.frames.at(-1).payload;
  assert.equal(panel.carryCustom, 900);
  assert.equal(panel.carryType, 0);
  assert.equal(table.members.find((m) => m.uid === user.uid).point, 500);
});

for (const reason of ["disabled", "stand", "offline", "insufficient"]) {
  test("no automatic reservation on " + reason, async () => {
    const authority = reason === "insufficient" ? seatFinanceAuthority() : undefined;
    const { users, table, handler, wallet } = await setup(70, 2, false, authority, [], reason === "insufficient" ? 1000 : 5);
    const target = reason === "insufficient" ? 100000 : 500;
    table.carryMin = target;
    for (const u of users) await toggle(u, 1, target);
    table.phase = "starting";
    table.startAt = 0;
    await handler.tick();
    const actor = users.find((u) => u.uid === table.hand.actorUid)!;
    if (reason === "disabled") await toggle(actor, 0, target);
    if (reason === "stand") await actor.send(SEND.SEND_NEXT_ROUND_STANDUP);
    actor.frames.length = 0;
    if (reason === "offline") {
      await handler.onClose(actor.ws);
      table.hand.deadline = 1;
    } else await fold(actor, 70);
    await handler.tick();
    await handler.tick();
    assert.equal(table.hand, null);
    assert.equal(table.members.some((m) => m.uid === actor.uid), false);
    assert.equal(wallet.carryRecord(actor.session), null);
    assert.ok(!actor.frames.some((m) => m.msgid === PUSH.CARRY_SCORE_RESULT));
  });
}

for (const config of [71, 2604, 2707, 2801, 3002, 3101, 3203]) {
  test("a seated player can replenish to a custom target after settlement " + config, async (t) => {
    let now = 1800000000000;
    t.mock.method(Date, "now", () => now);
    const { table, users, handler, wallet } = await setup(config);
    const user = users[0], chair = table.members.find((m) => m.uid === user.uid);
    const before = chair.point, target = 300000;
    if (config === 71) Object.assign(chair, { niuniuAuto: { status: 1, startPoint: 100000 } });
    await toggle(user, 1, table.carryMin);
    assert.deepEqual(await toggle(user, 4, target), { code: 0, carryType: 1, carryCustom: target });
    assert.equal(chair.point, before);
    user.frames.length = 0;
    const hand = table.hand;
    for (let i = 0; i < 500 && table.hand === hand; i++) {
      now += 30000;
      await handler.tick();
    }
    assert.equal(table.roomFeatures.totalHands, 1);
    const result = table.roomFeatures.players.get(user.uid);
    assert.ok(table.members.includes(chair));
    assert.equal(chair.point, target);
    assert.equal(wallet.carryRecord(user.session).amount, target);
    const pushes = user.frames.filter((m) => m.msgid === PUSH.CARRY_SCORE_RESULT && m.payload.uid === user.uid);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].payload.carryIn, target - (100000 + result.winLostScore));
    assert.ok(user.frames.some((m) => m.msgid === PUSH.JOIN_ROOM &&
      m.payload.uid === user.uid && m.payload.point === target));
    assert.equal(result.totalPoint, target - result.winLostScore);
    if (config === 71) assert.equal(Reflect.get(chair, "niuniuAuto").startPoint, result.totalPoint);
  });
}

test("wallet-only blackjack does not reserve money via auto carry", async () => {
  const { users, table, wallet } = await setup(3110);
  const user = users[0];
  const before = user.session.wallet;
  await user.send(2119, { carryType: 1, carryCustom: 300000 });
  assert.equal(Object.hasOwn(table.members[0], "autoCarry"), false);
  assert.equal(wallet.carryRecord(user.session), null);
  assert.equal(user.session.wallet, before);
});

test("a verified reconnect keeps the original seat setting and its full target", async () => {
  const { table, users, handler, connect } = await setup(70);
  const actor = users.find((u) => u.uid === table.hand.actorUid)!;
  await toggle(actor, 1, 101000);
  await handler.onClose(actor.ws);
  const fresh = await connect(actor.uid, "replacement");
  await fresh.send(SEND.SEND_CARRYIN);
  const panel = fresh.frames.at(-1).payload;
  assert.equal(panel.carryType, 1);
  assert.equal(panel.carryCustom, 101000);
  await fold(fresh, 70);
  assert.equal(table.members.find((m) => m.uid === actor.uid).point, 101000);
});

test("a rejected automatic reserve retries only the deficit without re-settling the hand", async () => {
  const authority = seatFinanceAuthority(), errors: unknown[] = [];
  const { table, users, handler } = await setup(70, 2, true, authority, errors, 5);
  const actor = users.find((u) => u.uid === table.hand.actorUid)!;
  const member = table.members.find((m) => m.uid === actor.uid);
  await toggle(actor, 1, 500);
  actor.frames.length = 0;
  await fold(actor, 70);
  const before = member.point;
  const apply = authority.common.cashApply;
  authority.common.cashApply = async () => { throw new Error("reserve rejected"); };
  const failed = await handler.tick();
  assert.ok(failed.some((r) => r.status === "rejected"));
  assert.equal(member.point, before);
  assert.ok(!actor.frames.some((f) => f.msgid === PUSH.CARRY_SCORE_RESULT));
  assert.equal(table.roomFeatures.players.get(actor.uid).totalPoint, 500);
  authority.common.cashApply = apply;
  await handler.tick();
  await handler.tick();
  assert.equal(member.point, 500);
  assert.equal(table.roomFeatures.players.get(actor.uid).totalPoint, 500 + (500 - before));
  assert.equal(actor.frames.filter((m) => m.msgid === PUSH.CARRY_SCORE_RESULT).length, 1);
  assert.equal(authority.calls.filter((c) => c.method === "settlement").length, 1);
});

test("matching the target exactly does not reserve additional money", async () => {
  const { table, users, handler } = await setup(70);
  const actor = users.find((u) => u.uid === table.hand.actorUid)!;
  const member = table.members.find((m) => m.uid === actor.uid);
  const before = member.point;
  await toggle(actor, 1, before);
  actor.frames.length = 0;
  await fold(actor, 70);
  await handler.tick();
  assert.equal(member.point, before);
  assert.ok(table.members.includes(member));
  assert.ok(!actor.frames.some((m) => m.msgid === PUSH.CARRY_SCORE_RESULT));
});

test("AOF never replenishes an all-in stack before payout, including a zero-chip loss", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const authority = seatFinanceAuthority();
  const { table, users, handler, wallet } = await setup(1927, 2, false, authority, [], 1);
  for (const user of users) {
    await toggle(user, 1, 100);
    user.frames.length = 0;
  }
  table.phase = "starting";
  table.startAt = 0;
  await handler.tick();
  assert.ok(table.hand);
  for (let i = 0; table.hand && i < 6; i++) {
    assert.ok(table.members.every((m) => m.point === 0));
    now = Number(table.hand.aofNextAt);
    await handler.tick();
  }
  assert.equal(table.hand, null);
  assert.equal(authority.calls.filter((c) => c.method === "settlement").length, 1);
  await handler.tick();
  await handler.tick();
  for (const user of users) {
    const member = table.members.find((m) => m.uid === user.uid);
    const net = table.roomFeatures.players.get(user.uid).winLostScore;
    const paid = 100 + net;
    assert.equal(member.point, Math.max(100, paid));
    assert.equal(wallet.carryRecord(user.session).amount, member.point);
    assert.equal(user.session.wallet, 100000 + net);
    const receipts = user.frames.filter((m) => m.msgid === 3230 && m.payload.uid === user.uid);
    assert.equal(receipts.length, paid < 100 ? 1 : 0);
    if (paid < 100) assert.equal(receipts[0].payload.carryIn, 100 - paid);
  }
});
