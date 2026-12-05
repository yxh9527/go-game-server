import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { LocalWallet } from "../../../cache/wallet/LocalWallet";
import * as bankers from "../../../game-server/src/core/hundred/banker";
import * as owner from "../../../game-server/src/core/hundred/card-shoe/table-owner";
import type { CardShoeSettings } from "../../../game-server/src/core/hundred/card-shoe/types";
import { bindRoomGame, createGameReleases } from "../../../game-server/src/game-release";
import { loadGames } from "../../../game-server/src/games/catalog";
import type { CatalogHundredGame } from "../../../game-server/src/games/catalog-types";

async function fixture(t: TestContext, roomType: number) {
  const base = await loadGames();
  const old = base.byRoomType.get(roomType);
  assert.ok(old?.kind === "hundred");
  const config = old.config as CardShoeSettings;
  const modes = {
    ...config.modes,
    1: { ...config.modes[1], playerBanker: false },
    4: { ...config.modes[4], tableOwner: false },
  };
  const next = Object.create(old, { config: { value: { ...config, modes } } }) as CatalogHundredGame;
  const candidate = {
    list: base.list.map((game) => game === old ? next : game),
    byRoomType: new Map(base.byRoomType).set(roomType, next),
  };
  const directory = await mkdtemp(path.join(tmpdir(), "card-shoe-release-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const releases = createGameReleases(base, {
    directory,
    load: async () => ({ loadGames: async () => candidate }),
    log: { info() {}, warn() {} },
  });
  async function activate() {
    await writeFile(path.join(directory, "active"), "v2");
    await releases.refresh();
    assert.equal(releases.gameOf(roomType), next);
  }
  function room(roomId: number, playMode: number) {
    const table = bindRoomGame(old!.createTable(roomId, roomType, { play_mode: playMode }), old!);
    const session = { userId: 42, wallet: 100000 };
    const replies = new Map<number, unknown>();
    const io = { wallet: new LocalWallet(), broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {} };
    const ctx = { table, session, io, send(id: number, body?: unknown) { replies.set(id, body); } };
    const game = () => releases.gameOf(roomType, table) as CatalogHundredGame;
    const cycle = (number: number) => game().engine.applyCycle!(io, table, number);
    async function banker(id: number, code: number) {
      replies.delete(id + 107);
      await game().onMessage(ctx, id, { bankerType: 1, amount: 10000, maxWinLoseAmount: 10000 });
      assert.partialDeepStrictEqual(replies.get(id + 107), { code });
    }
    return { ctx, table, session, game, cycle, banker, switchAtBoundary: () => releases.atBoundary(table, Date.now()) };
  }
  return { old, next, config, activate, room };
}

for (const roomType of [58, 59]) {
  test(`card-shoe ${roomType} keeps cancellations and collateral refunds on the bound banker release`, async (t) => {
    const f = await fixture(t, roomType);
    const queued = f.room(10101, 1), funded = f.room(10102, 1), compatible = f.room(10103, 0);
    for (const room of [queued, funded, compatible]) await room.banker(6133, 0);
    await bankers.boundary(funded.ctx, f.config.bankerAreas);
    assert.equal(funded.session.wallet, 90000);
    for (const room of [queued, funded, compatible]) await room.cycle(8);
    await f.activate();

    assert.equal(compatible.switchAtBoundary(), f.next, "mode 0 still supports its queued application");
    await compatible.banker(6134, 3);
    assert.equal(queued.switchAtBoundary(), f.old);
    await queued.banker(6134, 3);
    assert.equal(queued.session.wallet, 100000);
    assert.equal(queued.switchAtBoundary(), f.next);
    await queued.banker(6133, 1);

    assert.equal(funded.switchAtBoundary(), f.old);
    await funded.banker(6134, 2);
    assert.equal(funded.switchAtBoundary(), f.old, "a cancellation is not a refund");
    await bankers.boundary(funded.ctx, f.config.bankerAreas);
    assert.equal(funded.session.wallet, 100000);
    assert.equal(funded.switchAtBoundary(), f.next);
    await funded.banker(6133, 1);
  });

  test(`card-shoe ${roomType} finishes the old owner's accepted requests before disabling ownership`, async (t) => {
    const f = await fixture(t, roomType);
    const room = f.room(10104, 4);
    await room.cycle(8);
    owner.enter(room.ctx, { vipTableMode: 0 });
    assert.equal(owner.snapshot(room.table).hostUid, room.session.userId);
    await f.activate();
    assert.equal(room.switchAtBoundary(), f.old);

    room.table.shoeHands = f.config.ownerShuffleAfterHands;
    await room.game().onMessage(room.ctx, 6130, { betTime: 30, newShoe: true });
    room.game().onLeave(room.ctx);
    assert.equal(owner.snapshot(room.table).hostUid, 0);
    assert.equal(room.switchAtBoundary(), f.old);
    await room.cycle(8);
    assert.equal(owner.privilege(room.table).activeBetTime, 30);
    assert.equal(room.switchAtBoundary(), f.old, "the requested shoe has not been replaced yet");
    await room.cycle(80);
    await room.cycle(8);
    assert.equal(room.switchAtBoundary(), f.next);
    owner.enter(room.ctx, { vipTableMode: 0 });
    assert.equal(owner.snapshot(room.table).hostUid, 0);
  });
}
