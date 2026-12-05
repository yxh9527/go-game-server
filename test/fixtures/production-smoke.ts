import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { Script } from "node:vm";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";
import type { CjsManifest } from "../../scripts/cjs-types";
import type { GameCatalog } from "../../game-server/src/games/catalog-types";
import type { bindRoomGame, createGameReleases, gameForNewRoom } from "../../game-server/src/game-release";
import type { HundredNiuHand } from "../../game-server/src/games/hundred-niuniu/types";

const root = path.resolve(process.argv[2]);
const require = createRequire(import.meta.url);
const manifest: CjsManifest = require(path.join(root, "shared/cjs-manifest.json"));
const extension = manifest.bytecodeTarget ? ".jsc" : ".js";
if (manifest.bytecodeTarget) require(path.join(root, "ecosystem.config.cjs"));
const cjs = require(path.join(root, "shared/cjs-runtime" + extension));
assert.equal(typeof globalThis.importEx, "function");
const fromBundle = (file: string) => cjs.load(path.join(root, file.replace(/\.ts$/, extension)));
assert.equal(fs.existsSync(path.join(root, "test")), false);
assert.equal(fs.existsSync(path.join(root, "cache")), false);
const { createLogServer } = await fromBundle("logServer/index.ts");
const collector = createLogServer({ listenHost: "127.0.0.1", port: 0 });
await collector.start();
const logLine = JSON.stringify({ level: 50, msg: "production websocket smoke " + "x".repeat(32 * 1024) }) + "\n";
try {
  const ws = new WebSocket(`ws://127.0.0.1:${collector.getPort()}/?service=smoke`);
  const signal = AbortSignal.timeout(3000);
  await once(ws, "open", { signal });
  ws.send(logLine);
  const closed = once(ws, "close", { signal });
  ws.close();
  await closed;
} finally {
  await collector.stop();
}
for (const file of ["main.log", "error.log"]) {
  assert.ok(fs.readFileSync(path.join(root, "logs", file), "utf8").includes(logLine), file);
}
const rpcModule = await fromBundle("shared/rpc/index.ts");
for (const file of ["shared/rpc/index", "shared/rpc/index.js"]) {
  assert.equal(await globalThis.importEx(pathToFileURL(path.join(root, file)).href), rpcModule);
}
const { env, loadEnv, RpcAdapter } = rpcModule;
assert.equal(env.isDev, false, "production is set before the first business-module import");
loadEnv({ env: "dev" });
assert.equal(env.isDev, false, "production launcher overrides a stale dev YAML");
const rpc = new RpcAdapter();
assert.equal(rpc.gateway.constructor.name, "GatewayRpcProd");
assert.equal(rpc.common.constructor.name, "CommonRpcProd");
assert.equal(rpc.lobby.constructor.name, "LobbyRpcProd");
assert.equal(rpc.bus.constructor.name, "BusRpcProd");
const wallets = await fromBundle("game-server/src/wallet/index.ts");
assert.throws(() => wallets.createWallet({ mode: "local" }), /only available in dev/);
assert.throws(() => wallets.walletOf({}), /production wallet is required/);
assert.equal(wallets.createWallet({ mode: "online" }).mode, "online");
const { listenGameWebSockets } = await fromBundle("game-server/src/websocket-server.ts");
const sockets = listenGameWebSockets("127.0.0.1", 0, {
  onMessage(peer, frame) {
    queueMicrotask(() => peer.send(frame));
  },
  onClose() {},
});
try {
  const ws = new WebSocket(`ws://127.0.0.1:${sockets.port}/hundred`);
  ws.binaryType = "arraybuffer";
  const signal = AbortSignal.timeout(3000);
  await once(ws, "open", { signal });
  const frame = Uint8Array.of(0xc0, 0x00, 0x01, 0xff);
  const reply = once(ws, "message", { signal });
  ws.send(frame);
  const [event] = await reply;
  assert.deepEqual(new Uint8Array(event.data), frame);
  const closed = once(ws, "close", { signal });
  ws.close();
  await closed;
} finally {
  sockets.close();
}
const { createRegistry } = await fromBundle("game-server/src/registry.ts");
const { createHandler } = await fromBundle("game-server/src/create-handler.ts");
const registry = createRegistry();
const releaseLogs: unknown[] = [];
const runtime = {
  env: "prod" as const,
  registry,
  configs: [],
  config: { match_control_secret: "local-production-probe" },
  log: { ...console, info: (...values: unknown[]) => releaseLogs.push(...values) },
  wallet: wallets.createWallet({}, { rpc }),
};
const handler = await createHandler(runtime);
assert.ok(handler.games);
const releases = process.env.GOGAME_GAME_RELEASES!;
assert.ok(releaseLogs.includes("[game-release] v2 available for the next round"));
const releaseApi: { bindRoomGame: typeof bindRoomGame; createGameReleases: typeof createGameReleases; gameForNewRoom: typeof gameForNewRoom } =
  await fromBundle("game-server/src/game-release.ts");
const base: GameCatalog = handler.games;
const original = (type: number) => base.byRoomType.get(type)!;
const cashV2 = releaseApi.gameForNewRoom(runtime, 19)!;
assert.notEqual(cashV2, original(19));
const newCash = cashV2.createTable(190001, 19, {});
assert.equal(releaseApi.gameForNewRoom(runtime, 101), cashV2);
const slots = new Map([61, 63].map(type => [type, releaseApi.gameForNewRoom(runtime, type)!]));
for (const [type, game] of slots) assert.notEqual(game, original(type));
const { SeatGame } = await fromBundle("game-server/src/core/seat/SeatGame.ts");
assert.ok(cashV2 instanceof SeatGame, "staged games inherit the resident shared core");

const rounds = releaseApi.createGameReleases(base, { directory: releases, load: globalThis.loadGameRelease });
const desk = (type: number) => releaseApi.bindRoomGame(original(type).createTable(1, type, {}), original(type));
const cash = desk(19), niu = desk(24), unrelated = desk(58);
for (const table of [cash, newCash]) {
  table.members!.push({ uid: 1, pos: 0, point: 1000 }, { uid: 2, pos: 1, point: 1000 });
}
const baseSeconds = Number(original(19).config.betTime);
function dealCashHand(table: typeof cash, seconds: number) {
  const game = rounds.gameOf(19, table);
  assert.ok(game && "startRound" in game && typeof game.startRound === "function");
  let promptSeconds: number | undefined;
  const io = {
    forEachPlayer() {},
    broadcast(id: number, message: { leftTime?: number }) {
      if (id === 3433) promptSeconds = message.leftTime;
    },
  };
  const before = Date.now();
  game.startRound({ table, io });
  const deadline = table.hand?.deadline;
  assert.equal(promptSeconds, seconds, "client action prompt uses the bound release");
  assert.ok(deadline >= before + seconds * 1000 && deadline <= Date.now() + seconds * 1000,
    "server action deadline matches the prompt");
  return () => {
    assert.equal(table.hand?.deadline, deadline, "publication must not move an active hand's deadline");
    assert.ok("playTick" in game && typeof game.playTick === "function");
    game.playTick({ table, io }, deadline); // The heads-up small blind times out and folds.
    assert.equal(table.hand, null);
  };
}
const finishBaseHand = dealCashHand(cash, baseSeconds);
Object.assign(niu, { phase: "idle", startAt: 0 });
const config = unrelated.config;
async function select(id: string) {
  await fs.promises.writeFile(path.join(releases, "active.tmp"), id + "\n");
  await fs.promises.rename(path.join(releases, "active.tmp"), path.join(releases, "active"));
  await rounds.refresh();
}
await rounds.refresh();
for (const game of base.list) for (const type of game.roomTypes) {
  const expected = slots.get(type) ?? ([19, 101].includes(type) ? cashV2 : game);
  assert.equal(rounds.gameOf(type), expected, `v2 selection for ${type}`);
}
assert.equal(rounds.atBoundary(cash, Date.now()), original(19));
finishBaseHand();
const admission = { inning: 72, payouts: [] };
cash.roundAdmission = admission;
assert.equal(rounds.atBoundary(cash, cash.startAt!), original(19));
assert.equal(cash.roundAdmission, admission, "a publication cannot interrupt a funded admission");
delete cash.roundAdmission;
assert.equal(rounds.atBoundary(cash, cash.startAt!), cashV2);
dealCashHand(cash, 73)();
const finishNewHand = dealCashHand(newCash, 73);
const hundredDesk = desk(52);
const hundredIo = { wallet: runtime.wallet, broadcast() {}, sendUser() {}, forEachPlayer() {} };
async function advanceHundred(table: typeof hundredDesk) {
  const now = table.phaseEndsAt ?? Date.now();
  const game = rounds.atBoundary(table, now);
  assert.ok(game?.kind === "hundred");
  await game.engine.tick(hundredIo, table, now, { runtime });
  return game;
}
await advanceHundred(hundredDesk);
const oldHand = hundredDesk.hand as HundredNiuHand;
assert.notEqual(oldHand.ranks.a.cardType, "release rank");
await select("v3");
for (const game of base.list) for (const type of game.roomTypes) {
  if (type === 24 || type === 52) assert.notEqual(rounds.gameOf(type), game, `shared evaluator consumer ${type}`);
  else assert.equal(rounds.gameOf(type), slots.get(type) ?? ([19, 101].includes(type) ? cashV2 : game), `unchanged v3 entry ${type}`);
}
const hundred = rounds.gameOf(52)!;
const freshHundredDesk = releaseApi.bindRoomGame(hundred.createTable(3, 52, {}), hundred);
await advanceHundred(freshHundredDesk);
assert.equal((freshHundredDesk.hand as HundredNiuHand).ranks.a.cardType, "release rank");
// Drive every remaining phase through the same boundary check used by the room clock.
// The new desk is already dealing with B while the original desk still settles A's hand.
for (let tick = 0; tick < 12 && hundredDesk.hand; tick++) {
  assert.equal(hundredDesk.hand, oldHand);
  assert.equal(await advanceHundred(hundredDesk), original(52));
}
assert.equal(oldHand.settled, true);
assert.equal(hundredDesk.hand, null);
assert.equal(await advanceHundred(hundredDesk), hundred);
assert.equal((hundredDesk.hand as HundredNiuHand).ranks.a.cardType, "release rank");
assert.equal(rounds.pending(cash), false, "already adopted v2; v3 changed a different family");
assert.equal(rounds.atBoundary(niu, 1), rounds.gameOf(24));
const v3Niu = rounds.gameOf(24)!;
const stillPlaying = releaseApi.bindRoomGame(v3Niu.createTable(2, 24, {}), v3Niu);
assert.equal(rounds.pending(unrelated), false);
assert.equal(rounds.atBoundary(unrelated, 1), original(58));
assert.equal(unrelated.config, config);
await select("v2");
assert.equal(rounds.pending(cash), false);
assert.equal(rounds.atBoundary(niu, 1), original(24));
assert.equal(rounds.gameOf(52), original(52));
await select("base");
assert.equal(rounds.atBoundary(cash, cash.startAt!), original(19));
assert.equal(rounds.atBoundary(newCash, Date.now()), cashV2);
finishNewHand();
assert.equal(rounds.atBoundary(newCash, newCash.startAt!), original(19));
dealCashHand(newCash, baseSeconds)();
assert.equal(rounds.pending(niu), false);
await select("v3");
assert.equal(rounds.gameOf(24), v3Niu, "reactivation reuses the release still bound to a live desk");
assert.equal(rounds.pending(stillPlaying), false);
assert.equal(handler.getDevHoldemRecordDetail(1, 1), null);
const { signControl } = await fromBundle("shared/tournament-control.ts");
Object.assign(runtime, { rpc: { lobby: { async getMatch() { return { agent_id: 1, state: 2 }; } } } });
async function startCompetition(matchId: number) {
  const request = signControl(runtime.config.match_control_secret, {
    action: "start", agentId: 1, matchId,
    config: { startedAt: Date.now(), initPoint: 1000, levels: [{ min: 5, max: 10, bet: 0, interval: 60 }] },
    players: [1, 2].map(uid => ({ uid: matchId * 10 + uid, name: `p${uid}`, point: 1000 })),
  });
  let reply: { code: number; error?: string; data: { tables: { room_id: number }[] } };
  await handler.onMessage({ readyState: 1, send(message) { reply = JSON.parse(String(message)); } }, Buffer.from(JSON.stringify(request)));
  assert.equal(reply!.code, 200, reply!.error);
  return registry.getTable(reply!.data.tables[0].room_id, 1, "holdem");
}
await select("base");
const competitionA = await startCompetition(1);
await select("v2");
const competitionB = await startCompetition(2);
assert.equal(rounds.atBoundary(competitionA, Date.now()), original(101));
assert.equal(rounds.atBoundary(competitionB, Date.now()), cashV2);
await select("base");
assert.equal(rounds.atBoundary(competitionB, Date.now()), cashV2);
assert.equal(rounds.atBoundary(await startCompetition(3), Date.now()), original(101));
// A paid spin passes through the real JS/JSC entry, sampler, RPC adapter and claim validator.
// Only the external authority transport is local. Both releases use this same desk.
const { createRpcScratchTickets } = await fromBundle("game-server/src/core/scratch/rpc-tickets.ts");
for (const type of [61, 63]) {
  const boot = original(type);
  assert.ok(boot.kind === "slots");
  const table = boot.createTable(10000 + type, type, { game_type: 1004, finance_level: 1 });
  const serial = `${boot.config.ticketKind}-261110-0000001-01-7`;
  let ticket: { huMask: number[]; reelVersion: string };
  let claimed = 0;
  const scratchTickets = createRpcScratchTickets({ async scratch(operation, args) {
    switch (operation) {
      case "state": return { code: 0, denominations: boot.config.denominations, winMultipliers: boot.config.winMultipliers, pendingTickets: [] };
      case "allocate": return { code: 0, matchedSerials: [serial] };
      case "issue": {
        ticket = args.candidates[0].tickets[0];
        return { code: 0, newTickets: [{ serialFull: serial, faceValue: 100, gglKind: args.kind.toUpperCase() }] };
      }
      case "reveal": {
        claimed++;
        const hits = ticket.huMask.filter(s => s === boot.config.winSymbol).length;
        const multiplier = hits ? boot.config.winMultipliers[hits - 1] : 0;
        return { code: 0, serialFull: serial, faceValue: 100, huMask: ticket.huMask, huCount: hits, multiplier,
          winAmount: 100 * multiplier, gglKind: args.kind.toUpperCase(), purchaseRoomId: table.roomId, claimedAt: Date.now(), finalReportStored: true };
      }
      default: throw new Error(operation);
    }
  } }, { routes: { resolve: () => ({ number: 91000 + type }) } });
  for (const id of ["base", "v2", "base"]) {
    await select(id);
    const game = rounds.gameOf(type, table)!;
    assert.ok(game.kind === "slots");
    const { reelProfile: profile, winMultipliers, winSymbol } = game.config;
    const expectedVersion = createHash("sha256").update(JSON.stringify({ profile, winMultipliers, winSymbol })).digest("hex");
    const previous = claimed;
    await game.onMessage({ table, session: { agentId: 1, userId: 42, currency: "CNY", wallet: 1000 },
      io: { send() {}, sendUser() {}, forEachPlayer() {}, broadcast() {} },
      runtime: { env: "prod", scratchTickets, wallet: { async load() {}, guardExternalMoney() {} } },
      send(msg, body: { code: number }) { assert.equal(msg, 3713); assert.equal(body.code, 0); },
    } as Parameters<typeof game.onMessage>[0], 3701, { kind: boot.config.ticketKind, faceValue: 100, serialFull: "", revealMode: "RANDOM_BUY_REVEAL" });
    assert.equal(claimed, previous + 1);
    assert.equal(ticket!.reelVersion, expectedVersion);
    if (id === "v2") {
      assert.notDeepEqual(profile, boot.config.reelProfile);
      assert.ok(ticket!.huMask.every(symbol => symbol === 1 || symbol === 10));
    } else assert.equal(game, boot);
  }
}
const engine = await fromBundle("game-server/src/games/holdem/engine.ts");
const table = engine.createTexasTable(1, 19, { small_blind: 10, big_blind: 20 });
table.history.push({ currentInningNum: 1, firstGameList: [], secondGameList: [] });
assert.equal(engine.texasHistoryDetail(table, 1), null);
assert.equal(engine.texasHistoryPayload(table).totalNum, 0);
const web = await fromBundle("hall/src/web.ts");
assert.equal(web.HALL_DEV_PATCH, "");
const { createMatchStore, createRoomStore } = await fromBundle("hall/src/store.ts");
const { createApp } = await fromBundle("hall/src/create-app.ts");
const roomStore = createRoomStore();
roomStore.replace([
  { game_type: 1004, room_type: 61, game_room_config_id: 6101, carry_min: 500, state: 1 },
]);
const hall = await createApp({
  env: "prod",
  config: {},
  matchStore: createMatchStore(),
  roomStore,
  log: console,
});
const { createClientApp } = await fromBundle("client-web/src/app.ts");
// Exercise a recovered A competition and a B competition side by side against an
// actual staged Match business graph, including its shared snapshot implementation.
const { createMatchDispatch } = await fromBundle("match/src/match-release.ts");
const rows = [1, 2].map(id => ({ id, agent_id: 1, state: 2 }));
const recovered = await createMatchDispatch({ env: "prod", config: {}, store: { listMatches: async () => rows }, bus: {} }, {
  async readMatch(id) {
    return { row: rows[id - 1], state: { matchRelease: id === 1 ? "base" : "v2", outbox: [], registrations: {}, seq: id } };
  },
});
for (const id of ["v2", "base"]) {
  await select(id);
  const [oldCompetition, newCompetition] = await recovered.tournaments.snapshot({ agentId: 1 });
  assert.deepEqual([oldCompetition.sequence, newCompetition.sequence], [1, 2]);
  assert.equal(oldCompetition.presentation, undefined);
  assert.equal(newCompetition.presentation, "tournament-v2");
}
const match = await fromBundle("match/src/create-app.ts");
const matchApp = await match.createApp({
  env: "prod",
  config: { tournament_scheduler: false },
  store: {},
  bus: {},
});
async function heldResponse(url: string) {
  const upload = http.request(url + "/release-test/hold", { method: "POST", headers: { "Content-Type": "application/octet-stream" } });
  const admitted = once(upload, "response", { signal: AbortSignal.timeout(3000) });
  upload.write("first chunk");
  const [response] = await admitted;
  assert.equal(response.statusCode, 200);
  const result = (async () => { let body = ""; for await (const chunk of response) body += chunk; return body; })();
  return { finish() { upload.end("last chunk"); return result; } };
}
const client = createClientApp();
const servers = [hall, client, matchApp].map(app => http.createServer(app));
try {
  const urls = await Promise.all(servers.map(async server => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }));
  for (const id of ["base", "v2", "base"]) {
    await select(id);
    const [hallResponse, clientResponse, matchResponse] = await Promise.all([
      fetch(urls[0] + "/health"), fetch(urls[1] + "/2.0.1279/"),
      fetch(urls[2] + "/internal/v1/tournament", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"action":"snapshot"}' }),
    ]);
    assert.equal(hallResponse.status, 200);
    assert.ok((await hallResponse.text()).includes(id === "v2" ? '"hall-candidate"' : '"hall"'));
    assert.equal(clientResponse.status, 200);
    assert.equal((await clientResponse.text()).includes("<!--client-candidate-->"), id === "v2");
    assert.equal(matchResponse.status, 401);
    assert.equal((await matchResponse.json() as { msg: string }).msg, id === "v2" ? "match-v2 missing credentials" : "缺少登录凭证");
  }
  await select("v2");
  const held = await Promise.all(urls.slice(0, 2).map(heldResponse));
  // Both uploads are inside B before rollback; finish them after observing new A responses.
  await select("base");
  assert.equal((await (await fetch(urls[0] + "/health")).json() as {data:{service:string}}).data.service, "hall");
  assert.ok(!(await (await fetch(urls[1] + "/2.0.1279/")).text()).includes("<!--client-candidate-->"));
  assert.deepEqual(await Promise.all(held.map(r => r.finish())), ["accepted-v2:completed-v2", "accepted-v2:completed-v2"]);
} finally {
  await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
}
const scriptUrl = "/2.0.1279/assets/main/index.smoke.js";
for (const [app, url] of [
  [hall, "/21/0?userId=1&userToken=smoke&openId=1&v=2.0.1279"],
  [hall, "/api/internal/v1/do?op=38&gameType=1004"],
  [client, "/2.0.1279/"],
  [client, scriptUrl],
]) {
  const server = http.createServer(app);
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  try {
    const response = await new Promise<any>((resolve: (value?: any) => void, reject) => {
      http
        .get(
          {
            hostname: "127.0.0.1",
            port: (server.address() as import("node:net").AddressInfo).port,
            path: url,
            headers: { Host: "lobby.example.com" },
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              body += chunk;
            });
            res.on("end", () => resolve({ status: res.statusCode, body }));
          },
        )
        .on("error", reject);
    });
    assert.equal(
      response.status,
      200,
      "isolated smoke request must not redirect to a running dev service",
    );
    assert.doesNotMatch(response.body, /GOGAME-DEV|GOGAME-HALL|skip hundred cleanup/);
    if (url.includes("op=38")) {
      const body = JSON.parse(response.body);
      assert.equal(body.msgCode, 200);
      const count = body.data[0].roomInfoData[0].totalPeople;
      assert.ok(
        Number.isSafeInteger(count) && count > 0,
        "shared population is available without dev cache",
      );
    } else if (url === scriptUrl) {
      assert.match(response.body, /\bfunction preventSeatedRoomExit\(/);
      assert.match(response.body, /\bfunction selectHundredRoomSocket\s*\(/);
      assert.match(response.body, /\bfunction canonicalPanelProfile\s*\(/);
      new Script(response.body);
    }
  } finally {
    await new Promise<any>((resolve: (value?: any) => void) => server.close(resolve));
  }
}
console.log("production modules and HTTP apps work without test/cache");
