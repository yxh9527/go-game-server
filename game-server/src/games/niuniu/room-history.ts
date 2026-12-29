import { publicRoundFields } from "../../../../shared/public-round";
import { roundEndTime } from "../../../../shared/round-time";
import { userInfoOf } from "../../core/room/member";
import type {
  NiuniuTable,
  NiuniuHand,
  NiuniuSettlement,
  NiuniuHistoryPlayer,
  NiuniuHistoryRequest,
  NiuniuHistoryPayload,
} from "./types";

export function record(
  table: NiuniuTable,
  hand: NiuniuHand,
  results: readonly NiuniuSettlement[],
): void {
  table.history ||= [];
  if (table.history.some((row) => row.inning === table.currentInning)) return;
  const players = results.map((result): NiuniuHistoryPlayer => {
    const member = hand.players.find((p) => p.uid === result.uid)!;
    const profile = userInfoOf(member);
    return {
      ...structuredClone(result),
      userName: profile.name,
      userIcon: profile.icon,
      seeCardNo: (hand.rules || table.roomRules).seeCardNo,
      handCardListWithLaiZi: table.playMode === 7 ? result.handCardListWithLaiZi.slice() : [],
      posType: result.banker ? 1 : 0,
      cardTypePokers: result.handPais.slice(),
    };
  });
  table.history.push({
    inning: table.currentInning,
    createdAt: roundEndTime(table, table.currentInning),
    wildCardSpriteVersion: 1,
    viewers: [...hand.viewers],
    seeCardNo: (hand.rules || table.roomRules).seeCardNo,
    players,
  });
  table.history = table.history
    .filter((row) => Date.now() - row.createdAt < 8 * 3600000)
    .slice(-1000);
}

export function query(
  table: NiuniuTable,
  body: NiuniuHistoryRequest,
  uid: number | undefined,
): NiuniuHistoryPayload {
  const room = Number(body.roomId ?? body.gameRoomId ?? table.roomId);
  const records = (table.history || []).filter(
    (r) => Date.now() - r.createdAt < 8 * 3600000 && r.viewers.includes(Number(uid)) && room === table.roomId,
  );
  const page = Number(body.beginNum);
  const inning = body.inningNum !== undefined ? Number(body.inningNum) : page >= 0 ? page + 1 : 0;
  const row = records.find((r) => r.inning === inning) || (!(inning > 0) ? records.at(-1) : null);
  // Old in-memory records used 55..67. Convert only their network copy;
  // persisted original hands and the room's stored history are unchanged.
  const players =
    row?.players.map((player) =>
      !row.wildCardSpriteVersion && table.playMode === 7
        ? {
            ...player,
            handCardListWithLaiZi: player.handCardListWithLaiZi.map((card) =>
              card >= 55 && card <= 67 ? card + 5 : card,
            ),
          }
        : player,
    ) || [];
  return {
    gameRoomId: table.roomId,
    roomTypeName: "qznn",
    ante: table.ante,
    seeCardNo: row?.seeCardNo ?? table.roomRules.seeCardNo,
    blind: JSON.stringify({ ante: table.ante, seeCardNo: table.roomRules.seeCardNo }),
    totalNum: records.at(-1)?.inning || 0,
    dataInfo: {
      seeCardNo: row?.seeCardNo ?? table.roomRules.seeCardNo,
      currentInningNum: row?.inning || inning || 0,
      firstGameList: players,
      playMode: table.playMode,
      endTime: row?.createdAt || 0,
      ...publicRoundFields(row),
      reportMsg: { reportFree: 0, bigBlind: 0, innerReport: false, playerList: [] },
    },
  };
}
