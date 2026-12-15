import type { TableIO } from "../../game-types";
import type { FairTable } from "../../fair/types";
import { beginFairHand, finishFairHand, flushFairProof } from "../../fair/fair-code";

export function commitShoeHand(
  io: TableIO,
  table: FairTable,
  cards: readonly number[],
  start: number,
  actions: readonly string[],
  cutPos?: number,
) {
  const viewers: number[] = [];
  io.forEachPlayer?.((session) => {
    if (!session.bot && session.userId) viewers.push(session.userId);
  });
  beginFairHand(io, table, [], 0, undefined, {
    cutPos,
    shoe: {
      cards,
      viewers,
      actions: Object.fromEntries(actions.map((action, index) => [start + index, action])),
    },
  });
}

export function finishShoeHand(io: TableIO, table: FairTable, start: number, end: number) {
  const finish = () => {
    finishFairHand(table, [{
      publicDeckIndices: Array.from({ length: end - start }, (_, index) => start + index),
    }]);
    void flushFairProof(table);
  };
  const wallet = io.wallet as { deliver?(callback: () => void): void } | undefined;
  if (wallet?.deliver) wallet.deliver(finish);
  else finish();
}
