import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import express from "express";
import { MemoryStore } from "../../cache/slots/memoryStore";
import { DemoWallet } from "../../cache/slots/session";
import type { CjsManifest, CjsRuntime } from "../../scripts/cjs-types";
import type { createGameReleases } from "../../game-server/src/game-release";
import type { loadGames } from "../../game-server/src/games/catalog";
import type { HundredNiuHand } from "../../game-server/src/games/hundred-niuniu/types";
import { releaseImpact } from "../../scripts/game-release-impact";
import type { createSlotsService } from "../../slots/src/http/release";
import type { SlotsRpcDev } from "../../slots/src/rpc/dev";
import { DoubleFortuneBetRequest, SlotCommonResponse } from "../../slots/src/proto/48";
import { decodeSlotWire, encodeSlotWire, wirePosRaw } from "../../slots/src/core/pgEncryption";

// 只从构建产物加载被测服务，测试进程注入独立的内存钱包和存储，不连接线上后端。
const root = process.argv[2];
const releases = path.join(root, "releases");
const require = createRequire(import.meta.url);
const manifest = (dir: string): CjsManifest => require(path.join(dir, "shared/cjs-manifest.json"));
const base = manifest(root);
const v2 = manifest(path.join(releases, "v2"));
const v3 = manifest(path.join(releases, "v3"));
const core = manifest(path.join(releases, "core"));
const extension = base.bytecodeTarget ? ".jsc" : ".js";
function affected(left: CjsManifest, right: CjsManifest) {
  const impact = releaseImpact(left, right);
  assert.deepEqual(impact.reasons, []);
  return impact.changed.filter(name => name.startsWith("slots/src/games/"));
}
const game24 = "slots/src/games/www_24/logic";
const game48 = "slots/src/games/sxlm_48/logic";
assert.deepEqual(affected(base, v2), [game24]);
assert.deepEqual(affected(v2, v3), [game48, game24]);
assert.deepEqual(affected(v3, core), base.modules.filter(file => /^slots\/src\/games\/[^/]+\/logic\./.test(file))
  .map(file => file.slice(0, -extension.length)).sort());

if (base.bytecodeTarget) require(path.join(root, "ecosystem.config.cjs"));
const loader: CjsRuntime = require(path.join(root, "shared/cjs-runtime" + extension));
const load = (file: string) => loader.load(path.join(root, "slots/src", file + extension));
const events = new EventEmitter();
const counts = new Map<string, number>();
const log = { ...console, info(message: string) {
  if (!message.startsWith("[hot-import]")) return;
  const entry = message.split(":")[0];
  counts.set(entry, (counts.get(entry) ?? 0) + 1);
  events.emit(entry);
} };
const slotsEntry = "[hot-import] slots/src/http/handler.ts";
const catalogEntry = "[hot-import] game-server/src/games/catalog.ts";
const catalog = await loader.load(path.join(root, "game-server/src/games/catalog" + extension));
const registry = await loader.load(path.join(root, "game-server/src/game-release" + extension));
const games = await (catalog.loadGames as typeof loadGames)();
const rounds = (registry.createGameReleases as typeof createGameReleases)(games, {
  source: globalThis.hotSource!("game-server/src/games/catalog.ts"), log,
});
const original = rounds.gameOf(19)!;
const hundred = rounds.gameOf(52)!;
const unrelated = rounds.gameOf(58);
const tournament = await rounds.tournamentGame();
const service = await load("http/release") as { createSlotsService: typeof createSlotsService };
const { SlotsRpcDev: Rpc } = await load("rpc/dev") as { SlotsRpcDev: typeof SlotsRpcDev };
const wallet = new DemoWallet();
const store = new MemoryStore();
const rpc = new Rpc(wallet);
const form = { atk: wallet.open(24)!.atk, pf: "2", btt: "2", wk: "0_C" };
let now = 1000;
let draws = 0;
const slots = await service.createSlotsService({
  dev: false, log,
  services: {
    log: console, store, rpc, paidEnabled: true, now: () => now,
    // 首张盘面触发免费局，后续盘面不再加转。
    random: max => draws++ < 15 ? 0 : max - 1,
  },
});
const server = express().use(slots.http).listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address === "object");
const api = `http://127.0.0.1:${address.port}/game-api/`;
const originals = new Map<string, Buffer>();
function replace(name: string, version?: string, atomic = false) {
  const file = path.join(root, name + extension);
  if (!originals.has(file)) originals.set(file, readFileSync(file));
  const bytes = version ? readFileSync(path.join(releases, version, name + extension)) : originals.get(file)!;
  writeFileSync(atomic ? file + ".tmp" : file, bytes);
  if (atomic) renameSync(file + ".tmp", file);
}
function updated(...entries: string[]) {
  return Promise.all(entries.map(entry => once(events, entry, { signal: AbortSignal.timeout(6500) })));
}
const holdem = "game-server/src/games/holdem/config";
const niu = "game-server/src/games/hundred-niuniu/";
const config24 = "slots/src/games/www_24/config";
const utils48 = "slots/src/games/sxlm_48/utils";
const coreLogic = "slots/src/core/baseLogic";
async function info() {
  const response = await fetch(api + "win-win-won/v2/GameInfo/Get", {
    method: "POST", body: new URLSearchParams(form),
  });
  assert.equal(response.status, 200);
  const { dt } = await response.json();
  return [dt.ls.si.cs, dt.ls.si.rl];
}
async function spin(atk: string) {
  const pos = wirePosRaw(48);
  const request = DoubleFortuneBetRequest.create({ atk, id: "0", pf: 2, btt: 2, wk: "0_C", cs: 0.3, ml: 2 });
  const response = await fetch(api + "double-fortune/v4/Spin", {
    method: "POST", headers: { "content-type": "application/octet-stream" },
    body: Buffer.from(encodeSlotWire(DoubleFortuneBetRequest.toBinary(request), 95, pos)),
  });
  assert.equal(response.status, 200);
  const { plain } = decodeSlotWire(new Uint8Array(await response.arrayBuffer()), pos);
  return SlotCommonResponse.fromBinary(plain);
}
const resume = Promise.withResolvers<void>();
try {
  assert.deepEqual(await info(), [0.3, [1, 2, 3]]);
  const firstBatch = updated(slotsEntry, catalogEntry);
  replace(config24, "v2", true);
  replace(holdem, "v2");
  assert.deepEqual(await info(), [0.3, [1, 2, 3]], "防抖期间使用已发布的处理器");
  await firstBatch;
  assert.deepEqual(await info(), [0.9, [1, 2, 3]]);
  const cashV2 = rounds.gameOf(19)!;
  assert.equal(cashV2.config.betTime, 73);
  assert.equal(original.config.betTime, 11);
  assert.equal(rounds.gameOf(52), hundred);
  const tournamentV2 = await rounds.tournamentGame();
  assert.notEqual(tournamentV2.id, tournament.id);
  assert.equal((await rounds.tournamentGame(tournament.id)).game, tournament.game);
  const atk = wallet.open(48)!.atk;
  const admitted = Promise.withResolvers<void>();
  const getUser = rpc.getUser.bind(rpc);
  rpc.getUser = async (token, id) => {
    if (token === atk) {
      admitted.resolve();
      await resume.promise;
    }
    return getUser(token, id);
  };
  const inflight = spin(atk);
  await admitted.promise;
  const secondBatch = updated(slotsEntry, catalogEntry);
  replace(game24, "v3");
  replace(utils48, "v3", true);
  replace(niu + "config", "v3");
  replace(niu + "hand", "v3", true);
  await secondBatch;
  assert.equal(rounds.gameOf(19), cashV2);
  assert.equal(rounds.gameOf(58), unrelated);
  const next = rounds.gameOf(52)!;
  assert.ok(next.kind === "hundred");
  assert.notEqual(next, hundred);
  assert.equal(next.config.betSeconds, 29);
  const table = next.createTable(1, 52, {});
  await next.engine.tick({ wallet: {}, broadcast() {}, sendUser() {}, forEachPlayer() {} }, table, Date.now(), { runtime: {} });
  assert.equal((table.hand as HundredNiuHand).ranks.a.cardType, "release rank");
  assert.equal(counts.get(catalogEntry), 2);
  assert.equal(counts.get(slotsEntry), 2);
  await slots.sweep();
  assert.deepEqual(await info(), [0.9, [3, 2, 1]]);
  resume.resolve();
  const first = await inflight;
  assert.doesNotMatch(first.hashr, /^v3:/);
  assert.equal(first.nst, 2);
  assert.deepEqual(await spin(atk), first, "重发必须沿用原盘面");
  const beforeSweep = draws;
  now += 300_000;
  await slots.sweep();
  const player = wallet.player(wallet.session(atk)!);
  assert.equal(player.receipts.size, 2);
  assert.equal(player.rounds.length, 1);
  assert.equal(player.rounds[0].bd.length, 9);
  assert.partialDeepStrictEqual(player.rounds[0].bd[0].gd, { revision: 3, sid: first.sid }, "回收使用新版本工具并保留原局号");
  assert.equal(draws, beforeSweep, "回收不得重抽免费局");
  assert.match((await spin(wallet.open(48)!.atk)).hashr, /^v3:/);
  const changedCore = updated(slotsEntry);
  replace(coreLogic, "core");
  await changedCore;
  const invalid = await fetch(api + "win-win-won/v2/Spin", {
    method: "POST", body: new URLSearchParams({ ...form, id: "0", cs: "0.5", ml: "1", bn: "4" }),
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).err.cd, "core:INVALID_STAKE");
  // 真实文件事件的失败通知需要超时上限，不能靠固定等待猜测批次已完成。
  const failure = Promise.withResolvers<void>();
  const failureTimer = setTimeout(() => failure.reject(new Error("missing invalid module notification")), 6000);
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (String(args[0]).startsWith("[hot-import] slots/src/http/handler" + extension)) failure.resolve();
    else warn(...args);
  };
  try {
    writeFileSync(path.join(root, utils48 + extension), "incomplete upload");
    await failure.promise;
    assert.deepEqual(await info(), [0.9, [3, 2, 1]]);
  } finally {
    clearTimeout(failureTimer);
    console.warn = warn;
  }
  const rollback = updated(slotsEntry, catalogEntry);
  for (const [file, bytes] of originals) writeFileSync(file, bytes);
  await rollback;
  assert.equal(rounds.gameOf(19), original);
  assert.equal(rounds.gameOf(52), hundred);
  assert.deepEqual(await info(), [0.3, [1, 2, 3]]);
  assert.doesNotMatch((await spin(wallet.open(48)!.atk)).hashr, /^v3:/);
} finally {
  resume.resolve();
  for (const [file, bytes] of originals) writeFileSync(file, bytes);
  server.closeAllConnections();
  server.close();
  await store.close();
}
