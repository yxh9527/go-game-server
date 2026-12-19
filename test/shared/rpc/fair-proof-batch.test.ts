import test from "node:test";
import assert from "node:assert/strict";
import { createFairProofBatch } from "../../../shared/rpc/utils/fairProofBatch";

test("room proofs batch together and only the acknowledged record succeeds", async () => {
  let acknowledge!: (value: unknown) => void;
  let started!: (records: readonly unknown[]) => void;
  const request = new Promise<readonly unknown[]>((resolve) => { started = resolve; });
  const batch = createFairProofBatch((records) => {
    started(records);
    return new Promise((resolve) => { acknowledge = resolve; });
  });
  const record = { proofId: "p1", version: 1 };
  let done = false;
  const good = batch(record).then((receipt) => { done = true; return receipt; });
  const bad = assert.rejects(batch({ proofId: "p2" }), { status: 409 });
  record.version = 2;
  assert.deepEqual(await request, [{ proofId: "p1", version: 1 }, { proofId: "p2" }]);
  assert.equal(done, false);
  acknowledge({ results: [{ stored: true }, { stored: false, code: 9 }] });
  assert.deepEqual(await good, { stored: true });
  await bad;
});

test("proof batches are bounded and a failed RPC is not treated as a commit", async () => {
  const counts: number[] = [];
  const batch = createFairProofBatch(async (records) => {
    counts.push(records.length);
    if (counts.length === 1) throw Error("write failed");
    return { results: records.map(() => ({ stored: true })) };
  });
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, proofId) => batch({ proofId })));
  assert.deepEqual(counts, [8, 2]);
  assert.equal(results.filter((result) => result.status === "rejected").length, 8);
});
