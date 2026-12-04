import assert from "node:assert/strict";
import test from "node:test";
import type {
  FairTable,
  FairIO,
  StoredFairProof,
} from "../../../game-server/src/core/fair-types.ts";
import {
  beginFairHand,
  watchFairHand,
  flushFairProof,
  deliverAfterFairProof,
  restoreFairProof,
  fairCodeDetail,
} from "../../../game-server/src/core/fair-code.ts";

test("a viewer arriving during proof storage keeps the same record pending until the newer version is saved", async () => {
  const players = [
    { uid: 7, pos: 0 },
    { uid: 8, pos: 1 },
  ];
  const table: FairTable = {
    roomId: 700000,
    roomType: 19,
    gameId: "holdem",
    agentId: 7,
    currentInning: 1,
    createdAt: 1000,
    hand: { deck: [0, 1, 2, 3, 4, 5], board: [] },
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes: StoredFairProof[] = [],
    delivered: string[] = [];
  const io: FairIO = {
    env: "prod",
    broadcast() {},
    wallet: { deliver() {} },
    async writeFairProof(record) {
      writes.push(structuredClone(record));
      if (writes.length === 1) await gate;
    },
  };
  beginFairHand(io, table, players, 2);
  const record = table.fairCodes!.get(1)!,
    pending = table.fairPersistence!.pending;
  const task = flushFairProof(table);
  deliverAfterFairProof(table, {}, Buffer.from("one"), () => delivered.push("one"));
  watchFairHand(table, 9);
  deliverAfterFairProof(table, {}, Buffer.from("two"), () => delivered.push("two"));
  release();
  await task;
  assert.equal(table.fairCodes!.get(1), record);
  assert.equal(table.fairPersistence!.pending, pending);
  assert.equal(pending.get(1), record);
  assert.deepEqual(delivered, []);
  assert.equal(writes[0].viewers!.includes(9), false);
  await flushFairProof(table);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].notarizationCode, writes[0].notarizationCode);
  assert.equal(writes[1].viewers!.includes(9), true);
  assert.deepEqual(delivered, ["one", "two"]);
  assert.equal(pending.size, 0);
  const restored: FairTable = {
    currentInning: 1,
    fairCodes: new Map([[1, restoreFairProof(writes[1])]]),
  };
  assert.ok(fairCodeDetail(restored, 9, 1)!.pokerList.every((card) => card.secretKey === ""));
  assert.equal(fairCodeDetail(restored, 10, 1), null);
});
