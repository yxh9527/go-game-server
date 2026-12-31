import test from "node:test";
import assert from "node:assert/strict";
import { createRegistry, findConfig } from "../../game-server/src/registry";
import { seedRooms } from "../../cache/rpc/seed";
import { createWallet } from "../../game-server/src/wallet/index";
import { createHandler } from "../../game-server/src/create-handler";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec";
import { SEND, PUSH } from "../../game-server/src/messages";
import { OP } from "../../game-server/src/games/holdem/op";
import { ZJH_SEND, ZJH_OP } from "../../game-server/src/games/zjh/messages";
import type { GameRuntime } from "../../shared/types";

async function setup(configId: number) {
  const configs = seedRooms();
  const cfg = configs.find((r) => r.game_room_config_id === configId)!;
  const roomType = Number(cfg.room_type);
  const roomId = configId * 10000 + Number(cfg.room_index || 0);
  const registry = createRegistry();
  const wallet = createWallet({ mode: "local", local_balance: 1000000000 });
  const runtime: GameRuntime = {
    env: "dev", registry, configs, findConfig, wallet,
    gateway: {
      validateToken: async (token) => token !== "bad",
      getLoginData: async () => ({ agentId: 9 }),
    },
    log: { info() {}, error(...args) { assert.fail(String(args[0])); } },
  };
  const handler = await createHandler(runtime);
  async function connect(uid: number, token = "ok", foreground = false) {
    const frames = [];
    const ws = {
      readyState: 1,
      send(raw: Buffer) { frames.push(decodeFrame(raw)); },
      close() { this.readyState = 3; },
    };
    const send = (id: number, body = {}) => handler.onMessage(ws, encodeFrame(id, body));
    await send(SEND.ROOM_LOGIN, { userId: uid, userToken: token, roomId });
    if (token !== "bad") {
      if (!foreground) await send(SEND.SEND_JOIN_ROOM, { roomType, roomId });
      await send(SEND.LOGIN_ROOM, { roomId, backForground: foreground });
    }
    return { uid, ws, frames, send, session: registry.session(ws) };
  }
  const users = [await connect(71)];
  const table = registry.getTable(roomId, 9)!;
  if (roomType === 61 || roomType === 63)
    return { table, handler, users, wallet, registry, connect };
  const seats = [26, 28, 30].includes(roomType) ? table.roomRules.maxPeople : 2;
  for (let i = 0; i < seats; i++) {
    if (i) users.push(await connect(71 + i));
    await users[i].send(SEND.SEND_SITDOWN, { position: configId === 3110 ? i + 1 : i });
    if (configId !== 3110) await users[i].send(SEND.SEND_CARRY_SCORE, { carryIn: 1000 });
  }
  assert.equal(table.members.length, seats);
  table.phase = "starting";
  table.startAt = 0;
  await handler.tick();
  assert.ok(table.hand, "must start a real hand");
  return { table, handler, users, wallet, registry, connect };
}

for (const configId of [
  70, 1924, 1921, 1928, 1927, 2501, 134, 2503, 71, 19, 2410, 2406,
  2707, 2703, 3101, 3110, 3203, 2601, 2604, 2801, 2804, 3001, 3002,
]) {
  test("active hand survives socket replacement in room config " + configId, async () => {
    const { table, users, connect, handler, wallet, registry } = await setup(configId);
    const hand = table.hand, inning = table.currentInning;
    const old = users.find((p) => p.uid === hand.actorUid) || users[0];
    const member = table.members.find((m) => m.uid === old.uid);
    const deadline = hand.deadline, point = member.point, pos = member.pos;
    const carried = wallet.carryRecord(old.session)?.token;
    const sessionBalance = old.session.wallet;
    old.ws.close();
    await handler.onClose(old.ws);
    assert.equal(registry.session(old.ws), null);
    assert.equal(member.disconnected, true);
    const hints = [];
    const query = async () => {
      const socket = { readyState: 1, send: (raw) => hints.push(JSON.parse(String(raw))) };
      await handler.onMessage(socket, Buffer.from(JSON.stringify({
        type: "room-pool", action: "resume-seat", userId: old.uid, token: "ok",
      })));
      await handler.onClose(socket);
      return hints.at(-1).data;
    };
    assert.deepEqual(await query(), [{
      roomId: table.roomId, roomType: table.roomType, playMode: table.playMode || 0,
      gameRoomConfigId: configId, roomIndex: table.roomId % 10000,
    }]);
    assert.equal(member.disconnected, true, "checking the seat must not claim it");
    assert.equal(member.pendingDeparture, undefined);
    assert.equal(member.point, point);
    const fresh = await connect(old.uid, "replacement");
    assert.equal(fresh.session.inRoom, true);
    assert.equal(table.hand, hand);
    assert.equal(hand.deadline, deadline);
    assert.equal(table.currentInning, inning);
    assert.equal(table.members.find((m) => m.uid === old.uid), member);
    assert.equal(member.pos, pos);
    assert.equal(member.point, point);
    assert.equal(member.disconnected, undefined);
    assert.equal(member.departureSession, undefined);
    assert.deepEqual(await query(), [], "a connected seat cannot trigger auto-return");
    assert.equal(fresh.session.wallet, sessionBalance);
    assert.equal(wallet.carryRecord(fresh.session)?.token, carried);
    assert.equal(table.observers.some((o) => o.uid === old.uid), false);
    const snapshotId = ({26: 3800, 28: 4200, 30: 3850, 31: 4553})[table.roomType] || 3260;
    const snapshot = fresh.frames.findLast((r) => r.msgid === snapshotId)?.payload;
    assert.ok(snapshot, "missing snapshot " + snapshotId);
    if (table.roomType === 19 && !hand.aof) {
      assert.ok(fresh.frames.some((r) => r.msgid === PUSH.DZPK_OPERATION_PUSH));
      for (const row of snapshot.memberDeskInfos) {
        if (row.uid === old.uid) assert.deepEqual(row.handPais, member.hole);
        else assert.deepEqual(row.handPais, [-1, -1]);
      }
    }
    if ([26, 28, 30].includes(table.roomType)) {
      for (const row of snapshot.memberDeskInfos)
        assert.equal(Array.isArray(row.handCards), row.uid === old.uid);
    }
    if (configId === 3110) assert.equal((member as { casinoWalletSession?: unknown }).casinoWalletSession, fresh.session);
    await handler.onClose(old.ws);
    assert.equal(member.disconnected, undefined);
    assert.equal(table.hand, hand);
  });
}

for (const configId of [70, 2501]) {
  test("offline action waits until deadline, folds and releases once " + configId, async (t) => {
    let now = 1800000000000;
    t.mock.method(Date, "now", () => now);
    const { table, users, handler, wallet } = await setup(configId);
    const hand = table.hand;
    const old = users.find((p) => p.uid === hand.actorUid)!;
    const member = table.members.find((p) => p.uid === old.uid);
    if (configId === 70) hand.currentBet = member.streetBet;
    await handler.onClose(old.ws);
    now = hand.deadline - 1;
    await handler.tick();
    assert.equal(table.hand, hand);
    assert.equal(member.folded, false);
    now++;
    await handler.tick();
    assert.equal(member.folded, true);
    assert.equal(table.hand, null);
    assert.ok(!table.members.includes(member));
    assert.equal(wallet.carryRecord(old.session), null);
    const balance = old.session.wallet;
    await handler.onClose(old.ws);
    await handler.tick();
    assert.equal(old.session.wallet, balance);
    assert.equal(table.roomFeatures.totalHands, 1);
  });
  test("verified new login controls the existing turn and old socket cannot act " + configId, async () => {
    const { table, users, connect, handler } = await setup(configId);
    const hand = table.hand;
    const old = users.find((p) => p.uid === hand.actorUid)!;
    const bad = await connect(old.uid, "bad");
    assert.equal(bad.frames.at(-1).payload.opType, -1);
    assert.equal(old.ws.readyState, 1);
    const fresh = await connect(old.uid, "different");
    assert.equal(old.ws.readyState, 3);
    const id = configId === 70 ? SEND.DZPK_SEND_ACTION : ZJH_SEND.ACTION;
    const fold = { operation: configId === 70 ? OP.ABANDON : ZJH_OP.FOLD };
    await old.send(id, fold);
    await handler.onClose(old.ws);
    assert.equal(table.hand, hand);
    await fresh.send(id, fold);
    assert.equal(table.hand, null);
    assert.equal(table.roomFeatures.totalHands, 1);
    assert.ok(table.members.some((p) => p.uid === old.uid));
  });
}

test("holdem insurance uses the remaining decision time and cannot be bought twice", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const { table, users, handler, connect } = await setup(70);
  const [old, other] = users;
  const member = table.members.find((m) => m.uid === old.uid);
  const h = table.hand;
  h.street = "BET_TURN";
  h.board = h.deck.slice(h.deckPos, h.deckPos + 4);
  h.deadline = now + 25000;
  const offer = { outs: [12], odds: 3, fullPool: 20, baoBen: 10 };
  h.insurance = {
    announced: true, offers: new Map([[old.uid, offer], [other.uid, offer]]),
    purchases: new Map(), resolved: new Set(),
  };
  const original = member.point;
  await handler.onClose(old.ws);
  now += 8000;
  const second = await connect(old.uid);
  const tips = second.frames.find((r) => r.msgid === PUSH.DZPK_PUSH_INSURANCE_TIPS_MSG);
  assert.equal(tips.payload.leftTime, 17);
  assert.ok(!second.frames.some((r) => r.msgid === PUSH.DZPK_OPERATION_PUSH));
  const opponents = tips.payload.poolTipsList[0].handCard.filter((r) => r.uid !== old.uid);
  assert.ok(opponents.length && opponents.every((r) => r.handCard.every((c) => c === -1)));
  const request = { mainPool: 20, mainIndex: 1, amount: 20 };
  await second.send(SEND.DZPK_SEND_BUY_INSURANCE_REQ, request);
  assert.equal(member.point, original - 20);
  await handler.onClose(second.ws);
  const third = await connect(old.uid);
  assert.ok(!third.frames.some((r) => r.msgid === PUSH.DZPK_PUSH_INSURANCE_TIPS_MSG));
  await third.send(SEND.DZPK_SEND_BUY_INSURANCE_REQ, request);
  assert.equal(member.point, original - 20);
  assert.equal(h.insurance.purchases.size, 1);
});

test("casino reconnect keeps the accepted side wager and its wallet owner", async () => {
  const { table, users, handler, connect } = await setup(3110);
  const [old, target] = users;
  const seat = table.members.find((m) => m.uid === target.uid);
  const display = [1, 2, 3, 5, 6][seat.pos];
  await target.send(4501, { targetPos: display, betAmount: 100 });
  await old.send(4501, { targetPos: display, betAmount: 100 });
  const book = table.hand.sideWagers.get(old.uid);
  assert.equal(book.seats.size, 1);
  const balance = old.session.wallet;
  await handler.onClose(old.ws);
  const fresh = await connect(old.uid);
  assert.equal(book.session, fresh.session);
  assert.equal(fresh.session.wallet, balance);
  const snapshot = fresh.frames.findLast((m) => m.msgid === 4553).payload;
  assert.equal(snapshot.sideBets[old.uid][display].ante, 100);
});

for (const cfg of [6101, 6301]) {
  test("scratch ticket inventory survives reconnect without a second debit " + cfg, async () => {
    const { users, handler, connect } = await setup(cfg);
    const [old] = users;
    await old.send(SEND.GGL_SEARCH, {searchType: "SINGLE_TICKET", bookTail: "123", ticketTail: "02"});
    const serial = old.frames.findLast((r) => r.msgid === PUSH.GGL_SEARCH_RESULT).payload.matchedSerials[0];
    await old.send(SEND.GGL_PURCHASE, { faceValue: 100, purchaseMode: "RANDOM_SINGLE", serialFulls: [serial] });
    const bought = old.frames.findLast((r) => r.msgid === PUSH.GGL_PURCHASE_RESULT).payload;
    assert.equal(bought.newTickets.length, 1);
    await handler.onClose(old.ws);
    const fresh = await connect(old.uid);
    await fresh.send(SEND.GGL_STATE);
    const state = fresh.frames.findLast((r) => r.msgid === PUSH.GGL_STATE).payload;
    assert.equal(state.walletAmount, bought.walletAmount);
    assert.equal(state.pendingTickets[0].serialFull, serial);
  });
}

test("rejoining after an offline free-check deadline still folds on the next tick", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const { table, users, connect, handler } = await setup(70);
  const hand = table.hand;
  const old = users.find((p) => p.uid === hand.actorUid)!;
  const actor = table.members.find((m) => m.uid === old.uid);
  hand.currentBet = actor.streetBet;
  await handler.onClose(old.ws);
  now = hand.deadline;
  const fresh = await connect(old.uid);
  assert.equal(fresh.frames.some((r) => r.msgid === PUSH.DZPK_OPERATION_PUSH), false);
  await handler.tick();
  assert.equal(actor.folded, true);
  assert.equal(table.hand, null);
});

test("cash reconnect never cancels the player's earlier stand request", async () => {
  const { table, users, connect, handler, wallet } = await setup(70);
  const old = users.find((p) => p.uid === table.hand.actorUid)!;
  const member = table.members.find((m) => m.uid === old.uid);
  await old.send(SEND.SEND_NEXT_ROUND_STANDUP);
  await handler.onClose(old.ws);
  const fresh = await connect(old.uid);
  assert.equal(member.standAfterRound, true);
  assert.equal(fresh.frames.findLast((f) => f.msgid === PUSH.NEXT_ROUND_STANDUP_RES)?.payload, true);
  await fresh.send(SEND.DZPK_SEND_ACTION, { operation: OP.ABANDON });
  assert.equal(wallet.carryRecord(fresh.session), null);
  assert.ok(!table.members.includes(member));
  assert.ok(table.observers.some((m) => m.uid === old.uid));
});

test("foreground login restores only a verified original chair through the normal join checks", async () => {
  const { table, users, connect, handler } = await setup(70);
  const hand = table.hand, deadline = hand.deadline;
  const old = users.find((p) => p.uid === hand.actorUid)!;
  await handler.onClose(old.ws);
  const spectator = await connect(9901, "ok", true);
  assert.equal(spectator.session.inRoom, false);
  assert.equal(spectator.frames.some((m) => m.msgid === 3260), false);
  const fresh = await connect(old.uid, "new", true);
  assert.equal(fresh.session.inRoom, true);
  assert.equal(table.hand, hand);
  assert.equal(hand.deadline, deadline);
  assert.ok(fresh.frames.some((m) => m.msgid === PUSH.DZPK_OPERATION_PUSH));
});

for (const cfg of [1927, 71, 2707, 3101, 3110, 3203, 2604, 2801, 3002]) {
  test("offline chair is paid and removed at the original hand boundary " + cfg, async (t) => {
    let now = 1800000000000;
    t.mock.method(Date, "now", () => now);
    const { table, users, handler, wallet } = await setup(cfg);
    const old = users[0];
    const chair = table.members.find((p) => p.uid === old.uid);
    const hand = table.hand, inning = table.currentInning;
    await handler.onClose(old.ws);
    assert.equal(table.hand, hand);
    assert.ok(table.members.includes(chair));
    for (let step = 0; step < 500 && table.members.includes(chair); step++) {
      now += 30000;
      await handler.tick();
    }
    assert.equal(table.currentInning, inning);
    assert.equal(table.roomFeatures.totalHands, 1);
    assert.equal(table.members.includes(chair), false);
    assert.equal(table.observers.some((p) => p.uid === old.uid), false);
    assert.equal(wallet.carryRecord(old.session), null);
    const paid = old.session.wallet;
    await handler.onClose(old.ws);
    assert.equal(old.session.wallet, paid);
  });
}
