import { publicRoundFields } from "../../../../shared/public-round";
import { roundEndTime } from "../../../../shared/round-time";
import type { CardShoeHistoryDetail } from "./card-shoe/types";
import type {
  HundredHistoryTable,
  HundredHistoryPublicResult,
  HundredHistoryPayment,
  HundredHistoryExtra,
  HundredHistoryBetDetail,
} from "./types";
const MAX_RECORDS = 100;
type HistoryReader = Pick<HundredHistoryTable, "roomId" | "hundredHistory">;

export function record(
  table: HundredHistoryTable,
  publicResult: HundredHistoryPublicResult,
  viewers: ReadonlyMap<number, unknown>,
  settlements: ReadonlyMap<number, HundredHistoryPayment>,
  extras: ReadonlyMap<number, HundredHistoryExtra> = new Map(),
) {
  const history = (table.hundredHistory ||= []);
  if (history.some((row) => row.inning === table.inning)) return;
  const audience = new Set<number>();
  for (const [uid, viewer] of viewers) {
    if (Number.isSafeInteger(uid) && uid > 0 && !(viewer as { bot?: boolean } | null)?.bot)
      audience.add(uid);
  }
  for (const uid of extras.keys()) audience.add(uid);
  const personal: Record<number, Record<number, HundredHistoryBetDetail>> = {};
  for (const [uid, bets] of table.playerBets) {
    if (!audience.has(Number(uid))) continue;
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
    createdAt: roundEndTime(table, table.inning),
    viewers: [...audience],
    result: structuredClone(publicResult),
    personal,
    extras: structuredClone(Object.fromEntries(extras)),
  });
  history.sort((a, b) => a.inning - b.inning);
  if (history.length > MAX_RECORDS) history.splice(0, history.length - MAX_RECORDS);
}

export function list(table: HistoryReader, uid: unknown) {
  return {
    gameRoomId: table.roomId,
    list: (table.hundredHistory || [])
      .filter((row) => row.viewers.length === 0 || row.viewers.includes(Number(uid)))
      .map((row) => row.inning),
  };
}

export function detail(
  table: HistoryReader,
  uid: unknown,
  inning: number,
): CardShoeHistoryDetail | null {
  if (!Number.isSafeInteger(inning) || inning <= 0) return null;
  const row = table.hundredHistory?.find(
    (row) => row.inning === inning && (row.viewers.length === 0 || row.viewers.includes(Number(uid))),
  );
  return row
    ? {
        gameRoomId: table.roomId,
        currInning: row.inning,
        innerEndTime: row.createdAt,
        ...publicRoundFields(row),
        ...structuredClone(row.result),
        betDetailTableMap: structuredClone(row.personal[Number(uid)] || {}),
        ...structuredClone(row.extras?.[Number(uid)] || {}),
      }
    : null;
}
