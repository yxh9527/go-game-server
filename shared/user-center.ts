import type {
  HistoryKind,
  UserCenterRecord,
  UserCenterQuery,
  UserCenterPlayer,
  UserCenterSource,
  UserCenterCards,
  UserCenterHandRow,
  UserCenterRoomSummary,
  UserCenterResult,
  UserCenterResultFor,
  UserCenterLog,
} from "./types";
import { userInfoOf } from "../game-server/src/core/room/member";
import { holdemInsurance, totalPremium } from "./holdem-insurance";
export const TABLE_ROOM_TYPES = new Set([19, 20, 21, 24, 25, 26, 27, 28, 30, 31, 32]);
const names: Readonly<Partial<Record<number, string>>> = {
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
const score = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error("Invalid user-center score");
  return n;
};
const sum = (rows: readonly UserCenterRecord[], key: "net" | "effectiveBet"): number =>
  rows.reduce((total, row) => score(total + score(row[key] ?? 0)), 0);
function page<T>(rows: T[], query: Pick<UserCenterQuery, "page" | "size">, paged = false): T[] {
  return paged ? rows : rows.slice((query.page - 1) * query.size, query.page * query.size);
}
function replayPlayers(value: unknown): unknown[] {
  let list = value;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  return Array.isArray(list) ? list : [];
}
function normalizeReplayPlayers(value: unknown, holdem = false): unknown[] {
  return replayPlayers(value).map((raw) => {
    if (!raw || typeof raw !== "object") return raw;
    const player = raw as UserCenterPlayer & Record<string, unknown>;
    const sourceInfo =
      player.userInfo && typeof player.userInfo === "object"
        ? (player.userInfo as Record<string, unknown>)
        : {};
    const info = userInfoOf({
      uid: Number(player.uid),
      name: player.userName || player.name || sourceInfo.name || player.uid,
      icon: player.userIcon || player.icon || sourceInfo.icon,
    });
    return {
      ...player,
      ...(holdem ? holdemInsurance(player) : {}),
      userName: info.name,
      userIcon: info.icon,
      userInfo: { ...sourceInfo, uid: Number(player.uid), name: info.name, icon: info.icon },
    };
  });
}
export function recordHandRow(record: UserCenterRecord): UserCenterHandRow {
  const detail = record.detail || {};
  const holdem = Number(record.roomType) === 19;
  const replay = detail.replay as Record<string, unknown> | undefined;
  // The public settlement ID is independent of the ordinal used by op=46/52.
  const publicRoundId = record.publicRoundId || detail.publicRoundId || replay?.publicRoundId;
  const normalizedFirstGameList = normalizeReplayPlayers(
    detail.firstGameList ?? (holdem ? replay?.firstGameList : undefined),
    holdem,
  );
  const normalizedDetail: UserCenterRecord["detail"] = {
    ...detail,
    firstGameList: normalizedFirstGameList,
  };
  const nativeHistory = detail.nativeHistory;
  if (nativeHistory && typeof nativeHistory === "object") {
    const native = nativeHistory as Record<string, unknown>;
    const row = native.row;
    if (row && typeof row === "object") {
      normalizedDetail.nativeHistory = {
        ...native,
        row: {
          ...(row as Record<string, unknown>),
          firstGameList: normalizeReplayPlayers((row as Record<string, unknown>).firstGameList),
        },
      };
    }
  }
  if (replay && typeof replay === "object") {
    normalizedDetail.replay = {
      ...replay,
      firstGameList: normalizeReplayPlayers(replay.firstGameList, holdem),
    };
  }
  if (holdem) {
    // The player-center header reads the selected hand, not the action timeline.
    // Pre-existing reports may only have the pot under replay and premiums on seats.
    normalizedDetail.pot = Number(replay?.pot ?? detail.pot) || 0;
    normalizedDetail.totalInsurance = totalPremium(normalizedFirstGameList) ||
      Number(detail.totalInsurance ?? replay?.totalInsurance ?? replay?.insurance) || 0;
  }
  const cards = [19, 25].includes(Number(record.roomType))
    ? holdemUserCenterDetail(
        normalizedFirstGameList,
        record.userId,
        detail.commonCards,
        Number(record.roomType) === 25 ? 3 : 2,
      )
    : {};
  return {
    ...cards,
    ...normalizedDetail,
    ...(typeof publicRoundId === "string" && publicRoundId ? { publicRoundId } : {}),
    gameRoomId: record.roomId,
    currInning: record.inning,
    currentInningNum: record.inning,
    endTime: record.endedAt,
    innerEndTime: record.endedAt,
    roomInstanceId: record.roomInstanceId,
    ownScore: record.net,
    effectiveBet: record.effectiveBet,
    firstGameList: normalizedFirstGameList,
    roomType: record.roomType,
    playMode: record.playMode || 0,
  };
}

// Input players have already been scoped to the requesting player's visibility.
export function holdemUserCenterDetail(
  value: unknown,
  userId: unknown,
  board?: number[],
  holeCount = 2,
): UserCenterCards {
  let players: unknown = value;
  if (typeof players === "string") {
    try {
      players = JSON.parse(players);
    } catch {
      players = [];
    }
  }
  if (!Array.isArray(players)) players = [];
  // Stored player fields follow the existing scoped settlement schema. Parsing
  // the container alone does not validate arbitrary external record contents.
  const rows = players as UserCenterPlayer[];
  const own = rows.find((p) => Number(p.uid) === Number(userId));
  const winner = rows
    .filter((p) => Number(p.score) > 0 || (Number(p.score) === 0 && p.isWin === true))
    .sort((a, b) => b.score! - a.score!)[0];
  const winnerInfo =
    winner?.userInfo && typeof winner.userInfo === "object"
      ? (winner.userInfo as Record<string, unknown>)
      : {};
  const hole = (p: UserCenterPlayer | undefined) =>
    Number(p?.uid) === Number(userId) ? p?.handPais : p?.showCards;
  return {
    ownCards: (hole(own) || []).slice(0, holeCount),
    commonCards: (board || own?.commonPoker || []).slice(0, 5),
    winCards: (hole(winner) || []).slice(0, holeCount),
    winName: String(winner?.userName || winner?.name || winnerInfo.name || "—"),
    winScore: winner?.score ?? 0,
  };
}
function holdemRoomInsurance(records: readonly UserCenterRecord[], room: UserCenterRecord["room"]) {
  const latest = records.at(-1)!;
  const aggregate = latest.aggregate;
  let premiums = 0, own = 0;
  // Production usually returns one aggregate per room. Local history and
  // ungrouped room queries have one authorized record per hand instead.
  if (aggregate?.ownInsuranceProfit == null || aggregate.totalInsurance == null) {
    for (const record of records) {
      const detail = record.detail;
      const replay = detail?.replay as { firstGameList?: unknown } | undefined;
      const seats = replayPlayers(detail?.firstGameList ?? replay?.firstGameList ?? record.players);
      const viewer = seats.find((p) => Number((p as UserCenterPlayer)?.uid) === Number(record.userId));
      const personal = holdemInsurance(detail?.personalPlayer ?? viewer ?? detail);
      own = score(own + score(detail?.insuranceProfit ?? personal.insuranceProfit));
      premiums = score(premiums + score(detail?.totalInsurance ?? (totalPremium(seats) || personal.insuranceBet)));
    }
  }
  // The room snapshot includes hands played while this viewer sat out.
  // It is already cumulative and must never be added to the per-hand sum.
  return {
    ownInsuranceProfit: aggregate?.ownInsuranceProfit ?? own,
    totalInsurance: Math.max(score(room?.totalInsurance ?? 0), aggregate?.totalInsurance ?? premiums),
  };
}

function roomSummary(records: readonly UserCenterRecord[]): UserCenterRoomSummary {
  const latest = records.at(-1)!,
    first = records[0],
    aggregate = latest.aggregate || {},
    players = new Map<number, { uid: number; score: number; takeIn: unknown; userInfo: unknown }>();
  const saved = latest.roomType === 19
    ? latest.detail?.roomSummary as UserCenterRecord["room"] : undefined;
  const room = aggregate.roomSummaryPending && saved
    ? saved : latest.room ?? saved;
  for (const record of records)
    for (const p of record.players || []) {
      const old = players.get(Number(p.uid)) || {
        uid: Number(p.uid),
        score: 0,
        takeIn: p.takeIn,
        userInfo: p.userInfo,
      };
      old.score = score(old.score + score(p.score ?? 0));
      players.set(old.uid, old);
    }
  const total = aggregate.net ?? sum(records, "net"),
    hands = aggregate.totalHands ?? records.length,
    started = room?.createdAt ?? aggregate.startedAt ?? first.endedAt;
  const highlights = Array.isArray(room?.roomResults) && room.roomResults.length
    ? room.roomResults : [...players.values()];
  const incomplete = latest.roomType === 19 && !!latest.roomInstanceId && !highlights.length;
  return {
    ...room,
    ...(Number(latest.roomType) === 19 ? holdemRoomInsurance(records, room) : {}),
    ...(incomplete ? { roomSummaryPending: true } : {}),
    id: latest.roomId,
    gameRoomId: latest.roomId,
    roomInstanceId: latest.roomInstanceId,
    roomType: latest.roomType,
    playMode: latest.playMode || 0,
    createTime: started,
    endTime: latest.endedAt,
    currentScore: total,
    ownScore: total,
    totalHands: hands,
    totalInningNum: hands,
    manualBetNum: aggregate.manualBetNum ?? records.filter((r) => r.effectiveBet! > 0).length,
    walksNum: 0,
    totalStream: aggregate.effectiveBet ?? sum(records, "effectiveBet"),
    totalTakeIn: room?.totalTakeIn ?? (incomplete ? undefined : latest.takeIn),
    gameTime: Math.floor(Math.max(0, latest.endedAt - started) / 1000),
    roomResults: highlights,
    roomTypeName: names[latest.roomType] || String(latest.roomType),
    privateRoom: Boolean(latest.privateRoom),
    currentActivePoint: 0,
  };
}

export function projectUserCenter<K extends HistoryKind>(
  source: UserCenterSource,
  query: UserCenterQuery & { kind: K },
): UserCenterResultFor<K>;
export function projectUserCenter(
  source: UserCenterSource,
  query: UserCenterQuery,
): UserCenterResult;
export function projectUserCenter(
  source: UserCenterSource,
  query: UserCenterQuery,
): UserCenterResult {
  let records = (source.records || [])
    .filter(
      (r) =>
        Number(r.userId) === Number(query.userId) &&
        Number(r.agentId) === Number(query.agentId) &&
        (!r.currency || r.currency === query.currency) &&
        r.endedAt >= query.startTime &&
        r.endedAt <= query.endTime &&
        (!query.roomType || Number(r.roomType) === Number(query.roomType)) &&
        (!query.roomId || Number(r.roomId) === Number(query.roomId)) &&
        (!query.roomInstanceId || r.roomInstanceId === query.roomInstanceId) &&
        (!query.inning || Number(r.inning) === Number(query.inning)),
    )
    .sort((a, b) => a.endedAt - b.endedAt || String(a.id).localeCompare(String(b.id)));
  if (query.kind === "funds" || query.kind === "tickets") {
    const logs =
      source.logs ||
      (query.kind === "funds"
        ? records
            .filter((r) => Number.isSafeInteger(r.balance))
            .map((r) => ({
              id: r.id,
              createTime: r.endedAt,
              sourceType: 2,
              sourceId: r.roomId,
              point: r.net,
              lastPoint: r.balance,
              roomType: r.roomType,
            }))
        : []);
    const sorted: UserCenterLog[] = [...logs].sort(
      (a, b) =>
        Number(b.createTime) - Number(a.createTime) || String(a.id).localeCompare(String(b.id)),
    );
    return {
      count: source.total ?? sorted.length,
      pageNum: query.page,
      logs: page(sorted, query, source.paged),
    };
  }
  if (query.kind === "hands") {
    if (query.sortDesc) records.reverse();
    return {
      infoList: page(records, query, source.paged).map(recordHandRow),
      totalInning: source.total ?? records.length,
      ownJoinInning: source.total ?? records.length,
      ownScore: source.totalScore ?? sum(records, "net"),
      roomTypeName: names[records[0]?.roomType] || "",
      blind: JSON.stringify(records[0]?.room || {}),
    };
  }
  if (query.kind === "round") return records.length ? recordHandRow(records[0]) : null;
  if (query.kind === "match") return source.match || null;
  if (query.kind === "room") return records.length ? roomSummary(records) : null;
  if (query.kind === "matches")
    return { mttExploitsMsgs: source.matches || [], totalScore: source.totalScore || 0 };
  let infoList: (UserCenterRoomSummary | UserCenterHandRow)[];
  if (TABLE_ROOM_TYPES.has(Number(query.roomType))) {
    const groups = new Map<string, UserCenterRecord[]>();
    for (const record of records) {
      const key =
        record.roomInstanceId || `${Number(record.roomId)}:${Number(record.room?.createdAt) || 0}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(record);
    }
    infoList = [...groups.values()]
      .map(roomSummary)
      .sort((a, b) => b.endTime - a.endTime || b.gameRoomId - a.gameRoomId);
  } else infoList = records.slice().reverse().map(recordHandRow);
  return {
    infoList: page(infoList, query, source.paged),
    totalSize: source.total ?? infoList.length,
    totalScore: source.totalScore ?? sum(records, "net"),
    ownScore: source.totalScore ?? sum(records, "net"),
    pageNum: query.page,
    privateRoomOpen: false,
  };
}
