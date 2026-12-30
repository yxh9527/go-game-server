import test from "node:test";
import assert from "node:assert/strict";
import { createRegistry, findConfig } from "../../../game-server/src/registry";
import { createHandler } from "../../../game-server/src/create-handler";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import { SEND, PUSH } from "../../../game-server/src/messages";
import { encodeFrame, decodeFrame } from "../../../game-server/src/codec";
import { seedRooms } from "../../../cache/rpc/seed";
import { seatFinanceAuthority } from "../../fixtures/seat-finance-authority";
import type { GameRuntime } from "../../../shared/types";

async function fixture(count: number) {
  const authority = seatFinanceAuthority();
  const reads: number[] = [];
  const registry = createRegistry();
  const read = authority.common.cashRead;
  authority.common.cashRead = async (account) => {
    reads.push(account.userId);
    return read(account);
  };
  const wallet = createAuthoritativeWallet({ common: authority.common });
  const runtime: GameRuntime = {
    env: "prod", registry, wallet, configs: seedRooms(), findConfig,
    gateway: {
      validateToken: async (token) => token !== "bad",
      getLoginData: async () => ({ agentId: 7 }),
    },
    log: { info() {}, error(...args) { assert.fail(String(args[0])); } },
  };
  const handler = await createHandler(runtime);
  for (let uid = 1; uid <= count; uid++) {
    authority.add(uid);
    registry.bind({}, { userId: uid, agentId: 7, authenticated: true, currency: "CNY" });
  }
  authority.add(222);
  authority.add(333);
  function client(uid: number) {
    const frames = [];
    const ws = { readyState: 1, send: (data: Buffer) => frames.push(decodeFrame(data)),
      close() { this.readyState = 3; } };
    const send = (id: number, payload = {}) => handler.onMessage(ws, encodeFrame(id, payload));
    const login = (token = "ok") => send(SEND.ROOM_LOGIN, { userId: uid, userToken: token, roomId: 700000 });
    const join = () => send(SEND.SEND_JOIN_ROOM, { roomId: 700000, roomType: 19 });
    return { ws, frames, send, login, join };
  }
  return { registry, handler, wallet, runtime, authority, reads, client };
}

for (const count of [0, 10, 100]) {
  test("empty-table login reads only its owner with " + count + " unrelated users", async () => {
    const f = await fixture(count);
    const p = f.client(222);
    await p.login();
    assert.equal(p.frames[0].payload.opType, 0);
    assert.deepEqual(f.reads, [222]);
    await p.join();
    assert.equal(f.registry.session(p.ws).inRoom, true);
    assert.deepEqual(f.reads, [222, 222]);
    await p.send(SEND.LOGIN_ROOM);
    assert.ok(p.frames.some((frame) => frame.msgid === PUSH.ROOM_INFO));
    assert.deepEqual(f.reads, [222, 222, 222]);
    assert.equal(f.authority.cashCalls.length, 0);
  });
}

test("failed authentication and temporary control socket cleanup do no unrelated reads", async () => {
  const f = await fixture(100);
  const bad = f.client(222);
  await bad.login("bad");
  assert.equal(bad.frames[0].payload.opType, -1);
  await f.handler.onClose(bad.ws);
  assert.deepEqual(f.reads, []);
  const socket = { readyState: 1, send() {} };
  await f.handler.onMessage(socket, Buffer.from(JSON.stringify({
    type: "room-pool", action: "carry-room", token: "ok", userId: 222,
  })));
  await f.handler.onClose(socket);
  assert.deepEqual(f.reads, [222]);
});

test("join refreshes a funded table owner and replacement login cleans up exactly once", async () => {
  const f = await fixture(10);
  const old = f.client(222);
  await old.login();
  await old.join();
  await old.send(SEND.SEND_SITDOWN, { position: 0 });
  await old.send(SEND.SEND_CARRY_SCORE, { carryIn: 5 });
  const owner = f.authority.account(222);
  assert.equal(owner.carry.amount, 500);
  f.reads.length = 0;
  const peer = f.client(333);
  await peer.login();
  await peer.join();
  assert.deepEqual(f.reads, [333, 333, 222]);
  f.reads.length = 0;
  const next = f.client(222);
  await next.login("replacement");
  await next.join();
  await f.handler.onClose(old.ws);
  assert.ok(f.reads.every((uid) => uid === 222));
  assert.equal(f.authority.account(222).carry, null);
  assert.equal(f.authority.account(222).balance, 100000);
  assert.equal(f.authority.cashCalls.flatMap((c) => c.steps).filter((s) => s.kind === "release").length, 1);
});

test("an entry transaction cannot use unrelated balances left by previous transactions", async () => {
  const f = await fixture(1);
  const account = { agentId: 7, userId: 1, currency: "CNY" };
  await f.wallet.load(account);
  await assert.rejects(f.wallet.run(() => f.wallet.available(account), f.runtime, "entry"),
    /not refreshed/);
  assert.equal(f.authority.cashCalls.length, 0);
});
