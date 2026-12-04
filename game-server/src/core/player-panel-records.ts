import type {
  RoomPanelTable,
  PanelResult,
  PanelSnapshotOptions,
  RoomPanelHand,
  PanelHandRecord,
  PanelDisplayPlayer,
  NativePanelRow,
  PanelEnd,
  PanelParticipant,
} from "./player-panel-types.ts";
import { rel } from "../rel.ts";
const version = new URL(import.meta.url).searchParams.get("v") || "0";
const { userInfoOf } = await rel<typeof import("./member.ts")>(
  import.meta.url,
  "./member.ts",
  version,
);
const { parseList, publicPlayerHand } = await rel<typeof import("../../../shared/player-panel.ts")>(
  import.meta.url,
  "../../../shared/player-panel.ts",
  version,
);
export const panelRoomNames: Readonly<Partial<Record<number, string>>> = {
  19: "dzpk",
  24: "qznn",
  25: "ctjh",
  26: "jsmj",
  27: "sss",
  28: "csmj",
  30: "hzxl",
  31: "bj21",
  32: "sgya",
};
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
const endFields = [
  "winUid",
  "last5Cards",
  "fanjiangCards",
  "addFanCard",
  "winHuTypes",
  "drawCardUid",
  "drawCard",
  "finalHuBranchMap",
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

function snapshot(
  table: RoomPanelTable,
  results: readonly PanelResult[],
  {
    inning = table.currentInning,
    endedAt = Date.now(),
    board = table.hand?.board,
    publicResult,
    profiles = [],
  }: PanelSnapshotOptions = {},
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
      const info =
        profiles.find((m) => Number(m.uid) === Number(p.uid)) ||
        p.userInfo ||
        userInfoOf(member || p);
      const cards = parseList(p.showCards);
      return {
        ...pick(p, playerFields),
        uid: Number(p.uid),
        score: p.score,
        userName: p.userName || info.name || p.name || String(p.uid),
        userIcon: p.userIcon || info.icon || p.icon || "",
        // Only the requesting owner may recover their private cards below.
        handPais: [19, 25].includes(Number(table.roomType))
          ? parseList(
              participant?.hole || member?.hole || p.cards || p.ownCards || p.handPais,
            ).slice(0, Number(table.roomType) === 25 ? 3 : 2)
          : parseList(p.handPais || p.handCards || p.cardList),
        showCards: [19, 25].includes(Number(table.roomType))
          ? cards.length
            ? cards
            : Array(Number(table.roomType) === 25 ? 3 : 2).fill(-1)
          : parseList(p.showCards || p.handPais || p.handCards || p.cardList),
      };
    });
  return {
    roomId: Number(table.roomId),
    roomType: Number(table.roomType),
    playMode: Number(table.playMode) || 0,
    inning: Number(inning),
    endedAt: Number(endedAt) || 0,
    players,
    commonCards: parseList(board).slice(0, 5),
    end: pick(publicResult, endFields),
    dealerResults:
      Number(table.roomType) === 31
        ? structuredClone(table.hand?.actionList?.filter((p) => p.banker).at(-1)?.handResults || [])
        : [],
  };
}

// These are actual settled results, shared by all robots in this room. They
// belong to its lifetime and survive business reloads on the resident object.
// They never enter user-center persistence, funds, or synthetic profile data.
export function recordRoomPlayerHand(
  table: RoomPanelTable,
  results: readonly PanelResult[],
  publicResult?: unknown,
): void {
  const inning = table.currentInning;
  if (
    table.mtt ||
    !panelRoomNames[Number(table.roomType)] ||
    typeof inning !== "number" ||
    !Number.isSafeInteger(inning) ||
    inning <= 0
  )
    return;
  const records = (table.playerPanelHands ||= new Map<number, RoomPanelHand>());
  if (!records.has(inning)) records.set(inning, snapshot(table, results, { publicResult }));
}

export function roomPlayerPanelRecords(table: RoomPanelTable, targetId: unknown) {
  const records = (table.playerPanelHands ||= new Map<number, RoomPanelHand>());
  // Recover already-completed resident hands after hot update as well. Never
  // use the current hand or another room, and never invent missing timestamps.
  for (const row of [...(table.history || []), ...(table.mahjongHistory || [])]) {
    const inning = Number(row.currentInningNum ?? row.inning);
    if (!Number.isSafeInteger(inning) || inning <= 0 || records.has(inning)) continue;
    const results = resultList(row.firstGameList || row.players || row.result?.resultList);
    if (!results.length) continue;
    records.set(
      inning,
      snapshot({ ...table, hand: null, members: [] }, results, {
        inning,
        endedAt: Number(row.innerEndTime ?? row.createdAt ?? row.time) || 0,
        board: row.commonCards || results[0]?.commonPoker,
        publicResult: row.result,
        profiles: row.profiles,
      }),
    );
  }
  return [...records.values()].flatMap((record) => {
    const own = record.players.find((p) => p.uid === Number(targetId));
    return own
      ? [{ ...record, userId: Number(targetId), net: own.score, effectiveBet: own.xiaZhuData || 0 }]
      : [];
  });
}

export function playerPanelHandRow(record: PanelHandRecord, viewerId: unknown) {
  const roomType = Number(record.roomType) || 19;
  if ([19, 25].includes(roomType)) return publicPlayerHand(record, viewerId);
  const players = resultList(record.players),
    detail = record.detail || {},
    end = record.end || {};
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
  if ([26, 28, 30].includes(roomType)) {
    // The final Mahjong settlement has already released these hands publicly.
    let stored: unknown = {};
    try {
      stored =
        typeof detail.gameEndData === "string"
          ? JSON.parse(detail.gameEndData)
          : detail.gameEndData || {};
    } catch {}
    const result = rows.map((p) => ({
      ...p,
      handCards: parseList(p.handCards),
      groupCards: parseList(p.groupCards),
    }));
    const winner = result
      .filter((p) => (p.score ?? NaN) > 0)
      .sort((a, b) => (b.score ?? NaN) - (a.score ?? NaN))[0];
    const publicEnd: PanelEnd = { ...pick(stored, endFields), ...end };
    if (publicEnd.winUid === undefined) publicEnd.winUid = winner?.uid || 0;
    publicEnd.finalHuBranchMap ||= Object.fromEntries(
      result.map((p) => [
        p.uid,
        {
          huOperateCode: p.finalHuInfo?.huOperateCode || 0,
          huTypeList: p.finalHuInfo?.huTypeList || [],
        },
      ]),
    );
    row.gameEndData = JSON.stringify({ ...publicEnd, resultList: result, playerList: result });
  }
  if (roomType === 31 && record.dealerResults?.length)
    row.innerPlayerList.unshift({
      uid: 0,
      name: "",
      icon: "15",
      banker: true,
      score: 0,
      handResults: structuredClone(record.dealerResults),
    });
  return row;
}
