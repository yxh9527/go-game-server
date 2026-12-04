// Development history only. Resident room storage survives business hot reloads.
import type {
  HundredHistoryTable,
  HundredHistoryPublicResult,
  HundredHistoryPayment,
  HundredHistoryExtra,
  HundredHistoryBetDetail,
} from "../../game-server/src/core/hundred-history-types.ts";
const MAX_RECORDS = 100;
const TTL_MS = 8 * 3600000;

function records(table: HundredHistoryTable, now = Date.now()) {
  table.hundredHistory = (table.hundredHistory || [])
    .filter((row) => now - row.createdAt < TTL_MS)
    .slice(-MAX_RECORDS);
  return table.hundredHistory;
}

export function record(
  table: HundredHistoryTable,
  publicResult: HundredHistoryPublicResult,
  viewers: ReadonlyMap<number, unknown>,
  settlements: ReadonlyMap<number, HundredHistoryPayment>,
  extras: ReadonlyMap<number, HundredHistoryExtra> = new Map(),
) {
  const history = records(table);
  if (history.some((row) => row.inning === table.inning)) return;
  const personal: Record<number, Record<number, HundredHistoryBetDetail>> = {};
  for (const [uid, bets] of table.playerBets) {
    const result = settlements.get(Number(uid));
    if (!result) continue;
    personal[uid] = Object.fromEntries(
      bets.map((bet) => {
        const realScore = result.areaWinningScores[bet.areaId];
        return [
          bet.areaId,
          {
            areaId: bet.areaId,
            betScore: bet.total,
            realScore,
            score: bet.total * (table.hand?.betReserveFactor || 1) + realScore,
            tax: 0,
            odds:
              result.betOdds?.[bet.areaId] ??
              (table.hand?.areaOdds || table.rules!.betAreaOdds)[bet.areaId],
          },
        ];
      }),
    );
  }
  history.push({
    inning: table.inning,
    createdAt: Date.now(),
    viewers: [...new Set<number>([...viewers.keys(), ...settlements.keys()].map(Number))],
    result: structuredClone(publicResult),
    personal,
    extras: structuredClone(Object.fromEntries(extras)),
  });
  records(table);
}

export function list(table: HundredHistoryTable, uid: unknown) {
  return {
    gameRoomId: table.roomId,
    list: records(table)
      .filter((row) => row.viewers.includes(Number(uid)))
      .map((row) => row.inning)
      .sort((a, b) => a - b),
  };
}

export function detail(table: HundredHistoryTable, uid: unknown, inning: number) {
  if (!Number.isSafeInteger(inning) || inning <= 0) return null;
  const row = records(table).find(
    (row) => row.inning === inning && row.viewers.includes(Number(uid)),
  );
  return row
    ? {
        gameRoomId: table.roomId,
        currInning: row.inning,
        ...structuredClone(row.result),
        betDetailTableMap: structuredClone(row.personal[Number(uid)] || {}),
        ...structuredClone(row.extras?.[Number(uid)] || {}),
      }
    : null;
}
