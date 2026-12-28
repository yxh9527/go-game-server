import test from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame";
import { DragonTigerGame } from "../../../game-server/src/games/dragon-tiger/DragonTigerGame";
import { HundredHoldemGame } from "../../../game-server/src/games/hundred-holdem/HundredHoldemGame";
import { seedRooms } from "../../../cache/rpc/seed";
import { decodeFrame, encodeFrame } from "../../../game-server/src/codec";
import { PUSH } from "../../../game-server/src/messages";
import { fairCodeDetail, flushFairProof, restoreFairProof } from "../../../game-server/src/core/fair/fair-code";
import type { StoredFairProof } from "../../../game-server/src/core/fair/types";
import type { TableIO } from "../../../game-server/src/core/game-types";
import type { HundredHistoryRow } from "../../../game-server/src/core/hundred/types";
import * as history from "../../../game-server/src/core/hundred/room-history";

test("hundred Holdem commits the finalized nine-card hand after SHOWDOWN", async () => {
  const game = new HundredHoldemGame();
  const cfg = seedRooms().find((row) => row.game_room_config_id === 100 && row.room_index === 1);
  assert.ok(cfg);
  const table = game.createTable(1000001, 50, cfg);
  table.agentId = 7;
  const writes: StoredFairProof[] = [];
  let release!: () => void;
  const stored = new Promise<void>((resolve) => { release = resolve; });
  const io = {
    env: "prod",
    broadcast() {},
    async writeFairProof(row: StoredFairProof) {
      writes.push(row);
      await stored;
    },
  };
  await game.engine.tick(io, table, 1000);
  assert.equal(writes.length, 0, "opening does not persist a fair proof");
  for (let i = 0; i < 8 && writes.length === 0; i++) {
    await game.engine.tick(io, table, (table.phaseEndsAt || 0) + 1);
  }
  assert.equal(writes.length, 1, "SHOWDOWN commits the finalized shoe once");
  const showdown = table.state;
  await game.engine.tick(io, table, 100000);
  assert.equal(table.state, showdown, "settlement waits for proof storage");
  release();
  await flushFairProof(table);
  for (let i = 0; i < 12 && !table.hundredHistory?.length; i++) {
    await game.engine.tick(io, table, (table.phaseEndsAt || 0) + 1);
    await flushFairProof(table);
  }
  const proof = fairCodeDetail(table, 42, table.inning, true);
  assert.ok(proof);
  const dealt = proof.pokerList.filter((card) => card.secretKey);
  assert.equal(dealt.length, 9);
  assert.deepEqual(dealt.map((card) => JSON.parse(card.pokerInfo).index), table.hand?.dealt);
  assert.equal(proof.pokerList.length, 52);
  const cut = JSON.parse(proof.roomConfig).cutCardIndex;
  assert.ok(cut > 0 && cut < 52);
  assert.equal(cut, writes[0].cutCardIndex);
});

for (const game of [new BaccaratGame(), new DragonTigerGame()]) {
  test(`${game.id} commits the finalized shoe after cycle4 and only reveals dealt cards in replay`, async () => {
    const table = game.createTable(1400001, game.config.roomTypes[0], { play_mode: 0 }) as
      ReturnType<typeof game.createTable> & { hundredHistory?: HundredHistoryRow[] };
    table.agentId = 7;
    table.deckPos = 8;
    const shoe = table.deck.slice();
    const notifications: string[] = [], writes: StoredFairProof[] = [];
    let acknowledge!: () => void;
    const storageReady = new Promise<void>((resolve) => { acknowledge = resolve; });
    const io: TableIO = {
      env: "prod",
      broadcast(id, payload) {
        if (id === PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY) {
          const frame = decodeFrame(encodeFrame(id, payload));
          assert.ok(frame);
          notifications.push((payload as { notarizationCode: string }).notarizationCode);
        }
      },
      sendUser() {},
      send() {},
      forEachPlayer() {},
      async writeFairProof(proof) {
        writes.push(proof);
        await storageReady;
      },
    };
    const engine = game.engine as import("../../../game-server/src/core/hundred/card-shoe/types").CardShoeEngine;
    // Betting prepares the local hand only; fair proof waits until cycle4 finalizes.
    engine.applyCycle(io, table, 0);
    assert.equal(writes.length, 0);
    assert.ok(table.preparedHand);
    assert.equal(fairCodeDetail(table, 42, table.inning, true), null);

    engine.applyCycle(io, table, 4);
    assert.equal(writes.length, 1);
    assert.equal(writes[0]!.pokerList.length, shoe.length);
    assert.equal(new Set(writes[0]!.pokerList.map(({ encryptedStr }) => encryptedStr.length)).size, 1);
    assert.deepEqual(notifications, []);
    assert.equal(fairCodeDetail(table, 42, table.inning, true), null);
    assert.equal(game.advanceCycle({ table, io }), undefined);
    assert.equal(table.hundredPhaseIndex, undefined, "the room clock waits for storage");
    acknowledge();
    await flushFairProof(table);
    assert.deepEqual(notifications, [writes[0]!.notarizationCode]);
    assert.equal(fairCodeDetail(table, 42, table.inning, true), null);

    await engine.applyCycle(io, table, 6);
    await flushFairProof(table);
    const completed = writes.at(-1)!;
    assert.ok(completed.finishedAt);
    assert.equal(completed.notarizationCode, writes[0]!.notarizationCode);
    const expectedDealt = table.deck.slice(8, table.deckPos);
    assert.ok(expectedDealt.length >= 2);
    assert.deepEqual(history.list(table, 42).list, [table.inning]);
    assert.equal(fairCodeDetail(table, 42, table.inning), null);
    const restored = { roomType: table.roomType, fairCodes: new Map([[table.inning, restoreFairProof(completed)]]) };
    const proof = fairCodeDetail(restored, 42, table.inning, true)!;
    assert.ok(table.cutCardIndex! > 0 && table.cutCardIndex! < shoe.length);
    assert.equal(JSON.parse(proof.roomConfig).cutCardIndex, table.cutCardIndex);
    assert.equal(JSON.parse(proof.pokerList[0].pokerInfo).cutPos, table.cutIndex);
    const revealed = proof.pokerList.flatMap(({ secretKey, encryptedStr, pokerInfo, position }) => {
      if (!secretKey) {
        assert.equal(JSON.parse(pokerInfo).index, -1);
        return [];
      }
      const cipher = createDecipheriv("aes-256-ecb", Buffer.from(secretKey), null);
      const decoded = JSON.parse(Buffer.concat([
        cipher.update(Buffer.from(encryptedStr, "base64")),
        cipher.final(),
      ]).toString());
      const info = JSON.parse(pokerInfo);
      assert.equal(position, decoded.position);
      assert.equal(info.index, decoded.index);
      assert.equal(info.action, decoded.action);
      assert.match(info.action, game.id === "baccarat" ? /^(other|banker)_/ : /^(dragon|tiger)$/);
      return [decoded.index];
    });
    assert.deepEqual(revealed, expectedDealt);
  });
}
