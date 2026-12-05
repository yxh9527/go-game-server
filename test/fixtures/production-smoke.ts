import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { Script } from "node:vm";
import { pathToFileURL } from "node:url";
import type { CjsManifest } from "../../scripts/cjs-types";
import type { GameCatalog } from "../../game-server/src/games/catalog-types";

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
const handler = await createHandler({
  env: "prod",
  registry,
  configs: [],
  config: {},
  log: { ...console, info: (...values: unknown[]) => releaseLogs.push(...values) },
  wallet: wallets.createWallet({}, { rpc }),
});
assert.ok(handler.games);
const releases = process.env.GOGAME_GAME_RELEASES!;
assert.ok(releaseLogs.includes("[game-release] v2 available for the next round"));
const release = await globalThis.loadGameRelease!<{ loadGames(): Promise<GameCatalog> }>(
  path.join(releases, "v2"),
);
const stagedGames = await release.loadGames();
const baseShoe = handler.games.byRoomType.get(58);
const stagedShoe = stagedGames.byRoomType.get(58);
const { CardShoeGame } = await fromBundle("game-server/src/core/CardShoeGame.ts");
assert.notEqual(stagedShoe, baseShoe);
assert.ok(stagedShoe instanceof CardShoeGame, "a staged entry inherits the resident shared core");
assert.equal(handler.getDevHoldemRecordDetail(1, 1), null);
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
const match = await fromBundle("match/src/create-app.ts");
await match.createApp({
  env: "prod",
  config: {},
  store: {},
  bus: {},
});
const client = createClientApp();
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
