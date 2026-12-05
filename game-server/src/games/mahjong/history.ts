import { defineNativeHistory, nativeListResponse } from "../../core/history/native-history";
import { mahjongDiscardActions } from "../../../../shared/native-player-actions";
import { mahjongFamily } from "./config";

export const nativeHistory = defineNativeHistory({
  roomName: table => mahjongFamily(table.roomType),
  capture({ publicResult, profiles, events, hand, uid }, snapshot) {
    if (!publicResult?.resultList) return false;
    const { row } = snapshot;
    Object.assign(row, structuredClone(publicResult), { bankerPos: hand.bankerPos, roundList: events });
    row.playerList = publicResult.resultList.map(p => ({
      ...structuredClone(p), userInfo: profiles.get(Number(p.uid))?.userInfo,
      userName: p.name, userIcon: profiles.get(Number(p.uid))?.userIcon,
      handPais: structuredClone(p.handCards || []), paiList: structuredClone(p.handCards || []),
      isBanker: p.pos === hand.bankerPos, isWinner: p.uid === publicResult.winUid,
    }));
    row.flowerFan = Object.fromEntries(publicResult.resultList.map(p => [p.uid, p.flowerFan]));
    row.gangFan = Object.fromEntries(publicResult.resultList.map(p => [p.uid, p.gangFan]));
    snapshot.mahjongBehavior = { version: 1, playerId: uid, ...mahjongDiscardActions(hand, uid) };
    return true;
  },
  response: nativeListResponse,
});
