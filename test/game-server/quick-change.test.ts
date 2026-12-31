import { seatFinanceAuthority } from "../fixtures/seat-finance-authority";
import test from "node:test";
import assert from "node:assert/strict";
import { SEND, PUSH } from "../../game-server/src/messages";
import { OP } from "../../game-server/src/games/holdem/op";
import { ZJH_SEND, ZJH_OP } from "../../game-server/src/games/zjh/messages";
import { setup } from "../fixtures/seat-handler";

const quick = (opType: number) => ({ setType: 2, opType });
for (const configId of [70, 2501]) {
  test("folded chair changes tables once without cancelling the old bet " + configId, async () => {
    const { table, users, wallet, registry, handler } = await setup(configId, 3);
    const hand = table.hand;
    const actor = users.find((user) => user.uid === hand.actorUid)!;
    const chair = table.members.find((m) => m.uid === actor.uid);
    const before = chair.point, bet = chair.totalBet, balance = actor.session.wallet;
    const fold = (user: typeof actor) => configId === 70
      ? user.send(SEND.DZPK_SEND_ACTION, { operation: OP.ABANDON })
      : user.send(ZJH_SEND.ACTION, { operation: ZJH_OP.FOLD });
    if (configId === 2501) {
      await actor.send(SEND.COMMON_SWITCH_REQ, quick(1));
      assert.equal(actor.session.roomId, table.roomId);
    }
    await fold(actor);
    assert.ok(chair.folded);
    if (configId === 70) await actor.send(SEND.COMMON_SWITCH_REQ, quick(1));
    assert.notEqual(actor.session.roomId, table.roomId);
    const moved = registry.getTable(actor.session.roomId, 9)!;
    assert.equal(moved.members.find((m) => m.uid === actor.uid).point, before);
    assert.ok(!table.members.includes(chair));
    assert.ok(hand.participants.includes(chair));
    assert.equal(table.hand, hand);
    assert.ok(actor.frames.some((m) => m.msgid === PUSH.ROOM_TYPE_RESULT && m.payload.roomId === moved.roomId));
    assert.ok(actor.frames.some((m) => m.msgid === PUSH.ROOM_INFO && m.payload.roomId === moved.roomId));
    await actor.send(SEND.COMMON_SWITCH_REQ, quick(0));
    assert.equal(actor.frames.at(-1).payload.openType, 0);
    await fold(users.find((user) => user.uid === hand.actorUid)!);
    await handler.tick();
    assert.equal(table.hand, null);
    assert.equal(table.roomFeatures.players.get(actor.uid).winLostScore, -bet);
    assert.equal(actor.session.wallet, balance);
    assert.equal(wallet.carryRecord(actor.session).amount, before);
    assert.equal(actor.session.roomId, moved.roomId);
  });
}

for (const configId of [70, 2501, 71, 2707, 2601, 2801, 3001, 3101, 3110, 3203]) {
  test("same-tier quick change ignores requested room and keeps funding " + configId, async () => {
    const { table, users, registry, wallet } = await setup(configId, 2, false);
    const user = users[0], before = wallet.carryRecord(user.session)?.amount;
    const balance = user.session.wallet;
    await user.send(SEND.QUICK_CHANGE_TABLE, { roomId: 1, roomType: 101, playMode: 999 });
    const target = registry.getTable(user.session.roomId, 9)!;
    assert.notEqual(target.roomId, table.roomId);
    assert.equal(target.cfg.game_room_config_id, configId);
    assert.equal(target.playMode, table.playMode);
    assert.equal(target.members.filter((m) => m.uid === user.uid).length, 1);
    assert.equal(user.session.wallet, balance);
    assert.equal(wallet.carryRecord(user.session)?.amount, before);
    assert.equal(table.members.some((m) => m.uid === user.uid), false);
  });
}

test("active seat can cancel a pending change, and a replacement login never inherits it", async () => {
  const { table, users, connect } = await setup(71);
  const user = users[0];
  await user.send(SEND.COMMON_SWITCH_REQ, quick(1));
  assert.equal(user.frames.at(-1).payload.openType, 1);
  assert.equal(user.session.roomId, table.roomId);
  await user.send(SEND.COMMON_SWITCH_REQ, quick(2));
  assert.equal(user.frames.at(-1).payload.openType, 0);
  await user.send(SEND.COMMON_SWITCH_REQ, quick(1));
  const next = await connect(user.uid, "replacement");
  await next.send(SEND.COMMON_SWITCH_REQ, quick(0));
  assert.equal(next.frames.at(-1).payload.openType, 0);
  assert.equal(next.session.roomId, table.roomId);
});

for (const cfg of [70, 2501]) {
  test("authoritative fold transfers one reservation and settles against original wagers " + cfg, async () => {
    const authority = seatFinanceAuthority();
    const { table, users, registry } = await setup(cfg, 3, true, authority);
    const actor = () => users.find((user) => user.uid === table.hand.actorUid)!;
    const fold = () => cfg === 70
      ? actor().send(SEND.DZPK_SEND_ACTION, { operation: OP.ABANDON })
      : actor().send(ZJH_SEND.ACTION, { operation: ZJH_OP.FOLD });
    const user = actor(), original = structuredClone(authority.account(user.uid));
    await fold();
    await user.send(SEND.COMMON_SWITCH_REQ, quick(1));
    assert.notEqual(user.session.roomId, table.roomId);
    const target = registry.getTable(user.session.roomId, 9)!;
    const current = structuredClone(authority.account(user.uid));
    assert.equal(current.balance, original.balance);
    assert.equal(current.carry.amount, original.carry.amount);
    assert.notEqual(current.carry.token, original.carry.token);
    assert.equal(target.members[0].point, current.carry.amount);
    assert.deepEqual(authority.cashCalls.at(-1).steps.map((s) => s.kind), ["release", "reserve"]);
    await fold();
    assert.equal(table.hand, null);
    const settlement = authority.calls.find((c) => c.method === "settlement");
    const result = settlement.request.items.find((i) => i.userId === user.uid);
    assert.equal(result.carry.token, original.carry.token);
    assert.equal(result.payout, "0.00");
    assert.deepEqual(authority.account(user.uid), current);
    assert.equal(target.members[0].point, current.carry.amount);
  });
}

for (const cfg of [71, 2707, 3101, 3110, 3203, 2604, 2801, 3002]) {
  test("pending switch waits for a real hand boundary " + cfg, async (t) => {
    let now = 1800000000000;
    t.mock.method(Date, "now", () => now);
    const { table, users, handler, registry } = await setup(cfg);
    const user = users[0], hand = table.hand;
    await user.send(SEND.COMMON_SWITCH_REQ, quick(1));
    assert.equal(user.session.roomId, table.roomId);
    for (let i = 0; i < 500 && table.hand === hand; i++) {
      now += 30000;
      await handler.tick();
    }
    assert.equal(table.roomFeatures.totalHands, 1);
    assert.notEqual(user.session.roomId, table.roomId);
    const moved = registry.getTable(user.session.roomId, 9)!;
    assert.equal(moved.cfg.game_room_config_id, cfg);
    assert.ok(moved.members.some((m) => m.uid === user.uid));
  });
}

test("rejected cash transfer leaves the original carry and seat usable", async () => {
  const authority = seatFinanceAuthority(), errors: unknown[] = [];
  const { table, users, handler } = await setup(70, 2, false, authority, errors);
  const user = users[0], before = structuredClone(authority.account(user.uid));
  const apply = authority.common.cashApply;
  authority.common.cashApply = async () => { throw new Error("revision conflict"); };
  await user.send(SEND.COMMON_SWITCH_REQ, quick(1));
  assert.deepEqual(errors, ["quick table change failed"]);
  assert.equal(user.frames.at(-1).payload.openType, 0);
  assert.equal(user.session.roomId, table.roomId);
  assert.equal(table.members[0].point, before.carry.amount);
  assert.deepEqual(authority.account(user.uid), before);
  authority.common.cashApply = apply;
  table.startAt = 0;
  await handler.tick();
  assert.ok(table.hand);
});

test("manual change rejects an active wager and next-round stand takes priority", async () => {
  const { table, users } = await setup(70, 3);
  const user = users.find((u) => u.uid === table.hand.actorUid)!;
  await user.send(SEND.QUICK_CHANGE_TABLE);
  assert.equal(user.frames.at(-1).msgid, PUSH.QUICK_CHANGE_FAIL);
  await user.send(SEND.COMMON_SWITCH_REQ, quick(1));
  await user.send(SEND.SEND_NEXT_ROUND_STANDUP);
  await user.send(SEND.DZPK_SEND_ACTION, { operation: OP.ABANDON });
  assert.equal(user.session.roomId, table.roomId);
  assert.equal(table.members.find((m) => m.uid === user.uid).standAfterRound, true);
});

test("private rooms cannot be used to create a new public table", async () => {
  const { table, users } = await setup(70, 2, false);
  table.cfg.private_room = 1;
  await users[0].send(SEND.COMMON_SWITCH_REQ, quick(1));
  assert.equal(users[0].frames.at(-1).payload.openType, 0);
  assert.equal(users[0].session.roomId, table.roomId);
});

test("two transfers use different seats on the same waiting table and start the next hand there", async () => {
  const authority = seatFinanceAuthority();
  const { table, users, handler, registry } = await setup(70, 2, false, authority);
  await Promise.all(users.map((user) => user.send(SEND.COMMON_SWITCH_REQ, quick(1))));
  const target = registry.getTable(users[0].session.roomId, 9)!;
  assert.notEqual(target.roomId, table.roomId);
  assert.equal(users[1].session.roomId, target.roomId);
  assert.equal(new Set(target.members.map((m) => m.pos)).size, 2);
  assert.equal(table.members.length, 0);
  target.startAt = 0;
  await handler.tick();
  assert.ok(target.hand);
  for (const user of users) {
    await user.send(SEND.COMMON_SWITCH_REQ, quick(0));
    assert.equal(user.frames.at(-1).payload.openType, 0);
    assert.equal(user.session.roomId, target.roomId);
    const bets = authority.calls.filter((c) => c.method === "bet")
      .flatMap((c) => c.request.items).filter((i) => i.userId === user.uid);
    assert.equal(bets[0].carry.token, authority.account(user.uid).carry.token);
  }
});

test("3381 keeps an observer unfunded and does not follow a requested target", async () => {
  const { table, connect, wallet, registry } = await setup(70);
  const visitor = await connect(8951);
  const balance = visitor.session.wallet;
  await visitor.send(SEND.QUICK_CHANGE_TABLE, { roomId: 42 });
  const target = registry.getTable(visitor.session.roomId, 9)!;
  assert.notEqual(target.roomId, table.roomId);
  assert.ok(target.observers.some((o) => o.uid === visitor.uid));
  assert.ok(!target.members.some((m) => m.uid === visitor.uid));
  assert.equal(wallet.carryRecord(visitor.session), null);
  assert.equal(visitor.session.wallet, balance);
});
