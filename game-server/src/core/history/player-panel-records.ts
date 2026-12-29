import { roundEndTime } from "../../../../shared/round-time";
import type {
  RoomPanelTable,
  PanelResult,
  RoomPanelHand,
  PanelHandRecord,
  PanelDisplayPlayer,
  NativePanelRow,
  PlayerPanelProjection,
  PanelParticipant,
} from "./player-panel-types";
import { userInfoOf } from "../room/member";
import { parseList, publicPlayerHand } from "../../../../shared/player-panel";
import { boundRoomGame } from "../../game-release";
import type { CatalogEntry } from "../../games/catalog-types";

export function panelProjection(game: CatalogEntry | null | undefined, roomType: number) {
  return game?.kind === "normal" ? game.playerPanel?.[roomType] : undefined;
}
const playerFields = [
  "uid",
  "score",
  "isWin",
  "pos",
  "banker",
  "point",
  "xiaZhuData",
  "grabBankerPoint",
  "raiseMultiple",
  "multipleAnte",
  "cardTypeId",
  "niuType",
  "handCardListWithLaiZi",
  "evalResult",
  "handResults",
  "insuranceBet",
  "insuranceAmount",
  "insuranceProfit",
  "handCards",
  "groupCards",
  "huCard",
  "queType",
  "winLoseStatus",
  "finalHuInfo",
] as const;
function pick<T extends object, K extends keyof T>(
  source: T | null | undefined,
  fields: readonly K[],
): Partial<Pick<T, K>>;
function pick(source: unknown, fields: readonly string[]): Record<string, unknown>;
function pick(source: unknown, fields: readonly string[]): Record<string, unknown> {
  const values = source as Record<string, unknown> | null | undefined;
  return Object.fromEntries(
    fields
      .filter((key) => values?.[key] !== undefined)
      .map((key) => [key, structuredClone(values![key])]),
  );
}
// These lists come from the existing stored settlement schema. The filter in
// snapshot still rejects nonnumeric scores; this cast does not admit a payout.
const resultList = (value: unknown): PanelResult[] => parseList(value) as PanelResult[];

function publicCards(value: unknown, count: number): unknown[] {
  const cards = parseList(value);
  return cards.length ? cards.slice(0, count) : Array(count).fill(-1);
}

function snapshot(
  table: RoomPanelTable,
  projection: PlayerPanelProjection,
  inning: number,
  results: readonly PanelResult[],
  publicResult: unknown,
): RoomPanelHand {
  const participants: readonly PanelParticipant[] =
    table.hand?.statsPlayers || table.hand?.participants || table.hand?.players || [];
  const players = results
    .filter(
      (p): p is PanelResult & { score: number } =>
        Number.isSafeInteger(Number(p.uid)) && Number(p.uid) > 0 && Number.isSafeInteger(p.score),
    )
    .map((p) => {
      const participant = participants.find((m) => Number(m.uid) === Number(p.uid));
      const member =
        participant?.member ||
        participant ||
        table.members?.find((m) => Number(m.uid) === Number(p.uid));
      const info = p.userInfo || userInfoOf(member || p);
      const count = projection.privateCardCount;
      return {
        ...pick(p, playerFields),
        uid: Number(p.uid),
        score: p.score,
        userName: p.userName || info.name || p.name || String(p.uid),
        userIcon: p.userIcon || info.icon || p.icon || "",
        // Only the requesting owner may recover their private cards below.
        handPais: count
          ? parseList(participant?.hole || member?.hole || p.cards || p.ownCards || p.handPais).slice(0, count)
          : parseList(p.handPais || p.handCards || p.cardList),
        showCards: count
          ? publicCards(p.showCards, count)
          : parseList(p.showCards || p.handPais || p.handCards || p.cardList),
      };
    });
  return {
    roomId: Number(table.roomId),
    roomType: Number(table.roomType),
    playMode: Number(table.playMode) || 0,
    inning,
    endedAt: roundEndTime(table, inning),
    players,
    commonCards: projection.boardCardCount ? parseList(table.hand?.board).slice(0, projection.boardCardCount) : [],
    end: projection.captureEnd?.(publicResult) ?? {},
    dealerResults: projection.dealerResults?.(table) ?? [],
  };
}

// These settled results belong to the room; they never enter user-center
// persistence, funds, or synthetic profile data.
export function recordRoomPlayerHand(
  table: RoomPanelTable,
  results: readonly PanelResult[],
  publicResult?: unknown,
): void {
  const inning = table.currentInning;
  const projection = panelProjection(boundRoomGame(table), Number(table.roomType));
  if (
    table.mtt ||
    !projection ||
    typeof inning !== "number" ||
    !Number.isSafeInteger(inning) ||
    inning <= 0
  )
    return;
  const records = (table.playerPanelHands ||= new Map<number, RoomPanelHand>());
  if (!records.has(inning)) records.set(inning, snapshot(table, projection, inning, results, publicResult));
}

export function roomPlayerPanelRecords(table: RoomPanelTable, targetId: unknown) {
  if (!table.playerPanelHands) return [];
  return [...table.playerPanelHands.values()].flatMap((record) => {
    const own = record.players.find((p) => p.uid === Number(targetId));
    return own
      ? [{ ...record, userId: Number(targetId), net: own.score, effectiveBet: own.xiaZhuData || 0 }]
      : [];
  });
}

export function playerPanelHandRow(
  projection: PlayerPanelProjection,
  record: PanelHandRecord & { roomType: number },
  viewerId: unknown,
) {
  const { roomType } = record;
  if (projection.privateCardCount)
    return publicPlayerHand(record, viewerId, projection.privateCardCount, projection.boardCardCount ?? 0);
  const players = resultList(record.players);
  const rows: PanelDisplayPlayer[] = players.map((p) => ({
    ...pick(p, playerFields),
    uid: Number(p.uid),
    name: p.userName || p.name || p.userInfo?.name || String(p.uid),
    icon: p.userIcon || p.icon || p.userInfo?.icon || "",
    userName: p.userName || p.name || p.userInfo?.name || String(p.uid),
    userIcon: p.userIcon || p.icon || p.userInfo?.icon || "",
    handPais: parseList(p.showCards || p.handPais || p.handCards),
    cardList: parseList(p.showCards || p.handPais || p.handCards),
    isBanker: Boolean(p.banker),
    niuType: p.niuType ?? p.cardTypeId,
  }));
  const row: NativePanelRow = {
    gameRoomId: record.roomId,
    currInning: record.inning,
    currentInningNum: record.inning,
    roomType,
    playMode: record.playMode || 0,
    endTime: record.endedAt,
    innerEndTime: record.endedAt,
    ownScore: record.net,
    effectiveBet: record.effectiveBet || 0,
    innerPlayerList: rows,
    firstGameList: JSON.stringify(rows),
  };
  projection.finishRow?.(row, record);
  return row;
}
