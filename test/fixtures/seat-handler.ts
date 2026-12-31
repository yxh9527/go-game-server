import { seatFinanceAuthority } from "./seat-finance-authority";
import { createAuthoritativeWallet } from "../../game-server/src/wallet/authoritative";
import { createRoundFinance } from "../../game-server/src/wallet/round-finance";
import { createGameRouteIndex } from "../../shared/rpc/game-routes";
import assert from "node:assert/strict";
import { createRegistry, findConfig } from "../../game-server/src/registry";
import { seedRooms } from "../../cache/rpc/seed";
import { createWallet } from "../../game-server/src/wallet/index";
import { createHandler } from "../../game-server/src/create-handler";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec";
import { SEND } from "../../game-server/src/messages";
import type { GameRuntime } from "../../shared/types";

export async function setup(configId: number, players = 2, start = true,
  authority?: ReturnType<typeof seatFinanceAuthority>, errors?: unknown[], carryIn = 1000) {
  const configs = seedRooms();
  const cfg = configs.find((r) => r.game_room_config_id === configId)!;
  const roomType = Number(cfg.room_type);
  const roomId = configId * 10000 + Number(cfg.room_index || 0);
  const registry = createRegistry();
  const online = authority && createAuthoritativeWallet({ common: authority.common });
  if (online && authority) {
    for (let i = 0; i < players; i++) authority.add(71 + i);
    cfg.finance_level = 1;
    online.configureLottery(createRoundFinance(authority.common, {
      routes: createGameRouteIndex([{
        gameType: cfg.game_type, roomType, number: cfg.game_number,
        symbol: "quick-test", state: 1, isFrozen: 0,
      }]),
    }), [roomType]);
  }
  const wallet = online || createWallet({ mode: "local", local_balance: 1000000000 });
  const runtime: GameRuntime = {
    env: "dev", registry, configs, findConfig, wallet,
    gateway: {
      validateToken: async (token) => token !== "bad",
      getLoginData: async () => ({ agentId: 9 }),
    },
    log: { info() {}, error(...args) { if (errors) errors.push(args[0]); else assert.fail(String(args[0])); } },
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
  const seats = [26, 28, 30].includes(roomType) ? table.roomRules.maxPeople : players;
  for (let i = 0; i < seats; i++) {
    if (i) users.push(await connect(71 + i));
    await users[i].send(SEND.SEND_SITDOWN, { position: configId === 3110 ? i + 1 : i });
    if (configId !== 3110) await users[i].send(SEND.SEND_CARRY_SCORE, { carryIn });
  }
  assert.equal(table.members.length, seats);
  if (!start) return { table, handler, users, wallet, registry, connect };
  table.phase = "starting";
  table.startAt = 0;
  await handler.tick();
  assert.ok(table.hand, "must start a real hand");
  return { table, handler, users, wallet, registry, connect };
}
