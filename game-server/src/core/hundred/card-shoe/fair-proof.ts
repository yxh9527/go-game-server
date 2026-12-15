import type { FairIO, FairTable } from "../../fair/types";
import { beginFairHand, finishFairHand, flushFairProof, watchFairHand } from "../../fair/fair-code";

type PublicFairIO = FairIO & {
  forEachPlayer?(visit: (session: { bot?: boolean; userId?: number }) => void): void;
};

export function commitShoeHand(
  io: PublicFairIO,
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

export function finishShoeHand(
  io: FairIO, table: FairTable, start: number, end: number, viewers: readonly number[] = [],
) {
  const finish = () => {
    for (const uid of viewers) watchFairHand(table, uid);
    finishFairHand(table, [{
      publicDeckIndices: Array.from({ length: end - start }, (_, index) => start + index),
    }]);
    void flushFairProof(table);
  };
  const wallet = io.wallet as { deliver?(callback: () => void): void } | undefined;
  if (wallet?.deliver) wallet.deliver(finish);
  else finish();
}
