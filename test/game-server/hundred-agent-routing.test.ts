import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import WebSocket from "ws";
import { distributedGames } from "../fixtures/distributed-games.ts";
import {
  hundredGameServerForAgent,
  canonicalHundredRows,
  HUNDRED_ROOM_TYPES,
  hundredMode,
} from "../../shared/game-server-routing.ts";
import { requestRoomPool } from "../../hall/src/room-pool.ts";
import { createApp } from "../../hall/src/create-app.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";
import { decodeFrame } from "../../game-server/src/codec.ts";

test("agents pin to different nodes while each agent/game/mode shares exactly one live result, room list and auxiliary endpoint", async (t) => {
  const f = await distributedGames(t);
  if (!f) return;
  const owners = new Map();
  for (let agentId = 1; agentId <= 20; agentId++)
    owners.set(agentId, await hundredGameServerForAgent(f.runtime, agentId));
  assert.equal(new Set<any>([...owners.values()].map((owner) => owner.id)).size, 2);
  const agents = [...new Set<any>([...owners.values()].map((owner) => owner.id))].map(
    (id) => [...owners].find(([_agent, node]: any[]) => node.id === id)[0],
  );
  const agentOf = (uid) => Math.floor(uid / 100),
    profile = async (uid) => ({ agentId: agentOf(uid), userName: "user-" + uid });
  for (const game of f.games) game.runtime.gateway.getLoginData = profile;
  const hallRuntime = {
    env: "dev",
    hotVersion: "agent-hundred-hall",
    config: {
      ...f.runtime.config,
      game_server: f.nodes[0].address,
      public: {
        game_ws_url: f.nodes[0].public_ws_url,
        hundred_ws_url: f.nodes[0].public_hundred_ws_url,
      },
    },
    roomStore: { list: () => f.games[0].runtime.configs },
    matchStore: { listMatches: () => [] },
    rpc: { bus: { redis: f.redis }, lobby: {}, common: {} },
    log: {
      error(...args) {
        f.errors.push(args);
      },
    },
  };
  const hall = http.createServer(await createApp(hallRuntime as any));
  await new Promise<any>((resolve: (value?: any) => void) => hall.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    hall.closeAllConnections();
    return new Promise<any>((resolve: (value?: any) => void) => hall.close(resolve));
  });
  const query = async (uid, op, selection) =>
    await (
      await fetch(
        "http://127.0.0.1:" +
          (hall.address() as import("node:net").AddressInfo).port +
          "/api/internal/v1/do?" +
          new URLSearchParams({
            op: String(op),
            userId: String(uid),
            token: "token-" + uid,
            param: Buffer.from(new URLSearchParams(selection).toString()).toString("base64"),
          }),
      )
    ).json();
  const peers = [];
  t.after(() => {
    for (const peer of peers) peer.socket.terminate();
  });
  async function connect(node, uid, roomId, auxiliaryOnly = false) {
    const socket = new WebSocket("ws://" + node.address + (auxiliaryOnly ? "/hundred" : "")),
      peer = { socket, uid, messages: [] };
    peers.push(peer);
    socket.on("message", (raw) => {
      try {
        peer.messages.push(decodeFrame(raw));
      } catch {}
    });
    await new Promise<any>((resolve: (value?: any) => void, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const login = await f.request(
      peer,
      SEND.ROOM_LOGIN,
      { userId: uid, userToken: "token-" + uid, roomId, auxiliaryOnly },
      PUSH.ROOM_LOGIN,
    );
    return { peer, login };
  }
  for (const agent of agents) {
    const uid = agent * 100 + 1,
      otherUid = agent * 100 + 2,
      owner = owners.get(agent),
      game = f.games.find((game) => game.node.id === owner.id);
    const list = await query(uid, 38, { gameType: 1002 });
    assert.equal(list.msgCode, 200, JSON.stringify(list));
    const rows = list.data[0].roomInfoData;
    assert.equal(rows.length, 5);
    assert.equal(new Set<any>(rows.map((row) => row.playMode)).size, 5);
    assert.equal(list.data[0].hundredDomain, owner.address + "/hundred");
    assert.equal(
      game.runtime.registry.listAgentGameRooms(agent, "baccarat").length,
      0,
      "hall preview must not start an independent shoe",
    );
    const chosen = rows.find((row) => row.playMode === 0);
    const route = await query(uid, 45, {
      gameType: 1002,
      roomType: 58,
      gameRoomConfigId: chosen.gameRoomConfigId,
      roomIndex: chosen.roomIndex,
      playMode: 0,
    });
    assert.equal(route.msgCode, 200, JSON.stringify(route));
    assert.equal(route.data.domain, owner.address);
    assert.equal(route.data.hundredDomain, owner.address + "/hundred");
    const first = await connect(owner, uid, route.data.roomId);
    assert.equal(first.login.opType, 0);
    await f.request(
      first.peer,
      SEND.SEND_JOIN_ROOM,
      { roomId: route.data.roomId, roomType: 58 },
      PUSH.ROOM_TYPE_RESULT,
    );
    const second = await connect(owner, otherUid, route.data.roomId);
    assert.equal(second.login.opType, 0);
    await f.request(
      second.peer,
      SEND.SEND_JOIN_ROOM,
      { roomId: route.data.roomId, roomType: 58 },
      PUSH.ROOM_TYPE_RESULT,
    );
    const main = game.runtime.registry.getTable(route.data.roomId, agent, "baccarat");
    assert.ok(main);
    await f.request(first.peer, 6126, { roomType: 58 }, 6230);
    const discovery = await f.request(second.peer, 6126, { roomType: 58 }, 6230);
    assert.equal(discovery.length, 5);
    assert.equal(
      game.runtime.registry.listAgentGameRooms(agent, "baccarat").length,
      5,
      "all discovery paths create one room per mode",
    );
    // A single public result source is observed through both sessions.
    main.state = 4;
    main.lastResult = { player: [3, 4], banker: [0, 1], areas: [1], p: 9, b: 3, settled: true };
    main.phaseEndsAt = Date.now() + 10000;
    const snapA = await f.request(
      first.peer,
      6105,
      { roomType: 58, roomId: main.roomId, playMode: 0 },
      6205,
    );
    const snapB = await f.request(
      second.peer,
      6105,
      { roomType: 58, roomId: main.roomId, playMode: 0 },
      6205,
    );
    assert.equal(snapA.inning, snapB.inning);
    assert.deepEqual(snapA.ways, snapB.ways);
    assert.deepEqual(snapA.showdownPokers, snapB.showdownPokers);
    const original = main;
    await game.reload();
    assert.equal(game.runtime.registry.getTable(main.roomId, agent, "baccarat"), original);
    const legacy = game.runtime.configs.find(
      (row) =>
        row.room_type === 58 &&
        row.play_mode === 0 &&
        row.game_room_config_id !== chosen.gameRoomConfigId,
    );
    const legacyRoute = await query(uid, 45, {
      gameType: 1002,
      roomType: 58,
      gameRoomConfigId: legacy.game_room_config_id,
      roomIndex: legacy.room_index,
      playMode: 0,
    });
    assert.equal(
      legacyRoute.data.roomId,
      main.roomId,
      "old configuration IDs select the canonical room at hall",
    );
    const staleId = legacy.game_room_config_id * 10000 + legacy.room_index,
      stale = await connect(owner, agent * 100 + 3, staleId);
    assert.equal(stale.login.opType, 0);
    await f.request(
      stale.peer,
      SEND.SEND_JOIN_ROOM,
      { roomId: staleId, roomType: 58 },
      PUSH.ROOM_DISSMISS,
    );
    assert.equal(
      game.runtime.registry.getTable(staleId, agent, "baccarat"),
      null,
      "direct legacy room IDs cannot create another live room",
    );
    const wrong = f.nodes.find((node) => node.id !== owner.id),
      wrongLogin = await connect(wrong, uid, main.roomId);
    assert.equal(
      wrongLogin.login.opType,
      -1,
      "wrong instance cannot create a second shoe or supersede current login",
    );
    assert.equal(
      f.games
        .find((game) => game.node.id === wrong.id)
        .runtime.registry.getTable(main.roomId, agent, "baccarat"),
      null,
    );
    const normal = await query(uid, 45, { gameType: 19, roomType: 19, gameRoomConfigId: 70 });
    assert.equal(normal.msgCode, 200, JSON.stringify(normal));
    assert.equal(
      normal.data.hundredDomain,
      owner.address + "/hundred",
      "ordinary main placement does not control the auxiliary agent owner",
    );
    const normalNode = f.nodes.find((node) => node.address === normal.data.domain),
      normalPeer = await connect(normalNode, uid, normal.data.roomId);
    assert.equal(normalPeer.login.opType, 0);
    await f.request(
      normalPeer.peer,
      SEND.SEND_JOIN_ROOM,
      { roomId: normal.data.roomId, roomType: 19 },
      PUSH.ROOM_TYPE_RESULT,
    );
    const auxiliary = await connect(owner, uid, normal.data.roomId, true);
    assert.equal(auxiliary.login.opType, 0);
    const shortcuts = await f.request(auxiliary.peer, 6126, { roomType: 58 }, 6230);
    assert.equal(shortcuts.length, 5);
    assert.ok(
      [...game.runtime.registry.sessions.values()].some(
        (session) => session.userId === uid && session.loginRole === "hundred",
      ),
    );
    assert.equal(game.runtime.registry.listAgentGameRooms(agent, "baccarat").length, 5);
    for (const type of HUNDRED_ROOM_TYPES) {
      const list = await f.request(auxiliary.peer, 6126, { roomType: type }, 6230);
      assert.equal(
        list.length,
        canonicalHundredRows(game.runtime.configs).filter((row) => row.room_type === type).length,
      );
    }
    const groups = game.runtime.registry
      .listAgentGameRooms(agent)
      .filter((table) => table.kind === "hundred")
      .map((table) => `${table.roomType}:${hundredMode(table)}`);
    assert.equal(
      new Set<any>(groups).size,
      groups.length,
      "all hundred games obey the same agent/type/mode uniqueness rule",
    );
    await assert.rejects(f.directory.drain(owner.id, true), (error: any) => error.status === 409);
  }
  const third = await f.add();
  third.runtime.gateway.getLoginData = profile;
  for (const [agent, owner] of owners)
    assert.equal(
      (await hundredGameServerForAgent(f.runtime, agent)).id,
      owner.id,
      "scale-out never moves an assigned agent",
    );
  const prior = owners.get(agents[0]);
  await f.games.find((game) => game.node.id === prior.id).lease.release();
  await assert.rejects(
    hundredGameServerForAgent(f.runtime, agents[0]),
    (error: any) => error.status === 503,
  );
  const fails = await query(agents[0] * 100 + 1, 38, { gameType: 1002 });
  assert.notEqual(fails.msgCode, 200, "offline owner never silently opens a substitute");
  assert.ok(
    f.errors.every((error) => /not active|不属于当前实例|不可用/.test(String(error))),
    JSON.stringify(f.errors),
  );
});

test("concurrent first requests agree on a persistent agent owner and skipped/disabled duplicate rooms cannot split one mode", async (t) => {
  const f = await distributedGames(t);
  if (!f) return;
  const owners = await Promise.all(
    Array.from({ length: 30 }, () => hundredGameServerForAgent(f.runtime, 91)),
  );
  assert.equal(new Set<any>(owners.map((owner) => owner.id)).size, 1);
  assert.equal(await f.redis.hget("gogame:hundred-agent-owners:v1", "91"), owners[0].id);
  const rows = f.games[0].runtime.configs.filter((row) => row.room_type === 58),
    canonical = canonicalHundredRows(rows);
  assert.equal(canonical.length, 5);
  assert.deepEqual(
    canonicalHundredRows([...rows].reverse())
      .map((row) => row.game_room_config_id)
      .sort(),
    canonical.map((row) => row.game_room_config_id).sort(),
  );
  const list = await requestRoomPool(
    { ...f.runtime, env: "prod" },
    { userId: 10001, token: "token-10001" },
    "hundred-owner",
  );
  assert.equal(list.agentId, 17);
});
