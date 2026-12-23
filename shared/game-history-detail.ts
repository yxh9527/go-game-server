import type {
  ReplayReadRuntime,
  HistoryDetailIdentity,
  GameHistoryAccount,
  GameHistoryRequest,
  NativeHistoryDetail,
  ReplayDetail,
} from "./types";
import { queryHistory } from "./history-query";
import { queryHoldemReplay } from "./holdem-replay-store";
import { nativeHistorySnapshot } from "./native-history-snapshot";
import { userInfoOf } from "../game-server/src/core/room/member";

// The history transport validates the container; this existing record view is
// used only to match the authenticated identity before rendering its detail.
export function nativeHistoryDetail(record: HistoryDetailIdentity): NativeHistoryDetail | null {
  const native = nativeHistorySnapshot(record);
  if (!native?.row || native.finalOnly) return null;
  const rows = (native.row.playerList || native.row.firstGameList || []).map((player) => {
    const info = userInfoOf({
      uid: Number(player.uid),
      name: player.userInfo?.name ?? player.userName ?? player.name,
      icon: player.userInfo?.icon ?? player.userIcon ?? player.icon,
    });
    return {
      ...player,
      userName: info.name,
      userIcon: info.icon,
      userInfo: { ...player.userInfo, uid: Number(player.uid), name: info.name, icon: info.icon },
    };
  });
  return {
    exploitsInfoMsgs: [
      {
        gameInningId: record.roomId + "_" + record.inning,
        gameRoomUnion: {
          gameRoomId: record.roomId,
          roomConfig: JSON.stringify(native.config || {}),
        },
        inningResults: JSON.stringify(rows),
        inningInfo: JSON.stringify({
          ante: native.ante,
          pot: native.row.pot,
          forceShowCard: native.forceShowCard,
          userGameBackDetailMap: Object.fromEntries(rows.map((p) => [p.uid, p])),
        }),
        roundList: JSON.stringify(native.events || []),
        pot: native.row.pot,
        memberResults: rows
          .filter((p) => Number(p.uid) > 0)
          .map((p) => ({
            uid: p.uid,
            pos: p.pos,
            userInfo: p.userInfo,
            openingPoint: p.openingPoint,
            point: p.openingPoint,
            score: p.score,
          })),
      },
    ],
  };
}

export async function queryGameHistoryDetail(
  runtime: ReplayReadRuntime,
  account: GameHistoryAccount,
  request: GameHistoryRequest = {},
): Promise<NativeHistoryDetail | ReplayDetail | null> {
  const roomId = Number(request.roomId ?? request.gameRoomId),
    inning = Number(request.inningNum),
    roomType = Number(request.roomType) || 0;
  if (
    !Number.isSafeInteger(roomId) ||
    roomId <= 0 ||
    !Number.isSafeInteger(inning) ||
    inning <= 0 ||
    !Number.isSafeInteger(roomType) ||
    roomType < 0 ||
    roomType > 10000
  )
    throw Object.assign(new Error("无效房间或牌局编号"), { status: 400 });
  if (roomType === 101) return queryHoldemReplay(runtime, account, request, true);
  const endTime = Date.now(),
    source = await queryHistory(
      runtime,
      {
        ...account,
        kind: "round",
        roomType,
        roomId,
        roomInstanceId: String(request.roomInstanceId || ""),
        inning,
        page: 1,
        size: 1,
        startTime: endTime - 30 * 86400000,
        endTime,
        sortDesc: true,
      },
      { relativeWindowMs: 30 * 86400000 },
    );
  const records = source.records as HistoryDetailIdentity[] | undefined;
  const record = records?.find(
    (r) =>
      Number(r.userId) === Number(account.userId) &&
      Number(r.agentId) === Number(account.agentId) &&
      r.currency === account.currency &&
      Number(r.roomId) === roomId &&
      (!request.roomInstanceId || r.roomInstanceId === request.roomInstanceId) &&
      Number(r.inning) === inning &&
      (!roomType || Number(r.roomType) === roomType),
  );
  if (record?.detail?.nativeHistory?.row) return nativeHistoryDetail(record);
  if (record?.roomType === 19 || (!record && !roomType))
    return queryHoldemReplay(runtime, account, request, true);
  return null;
}
