import { defineNativeHistory } from "../../core/history/native-history";
import { seatChoiceActions } from "../../../../shared/native-player-actions";
import config from "./config";

export const nativeHistory = defineNativeHistory({
  roomName: config.confRoomType,
  single: true,
  capture({ table, hand, uid }, snapshot) {
    const { row } = snapshot;
    row.playMode = table.playMode;
    row.seeCardNo = (hand.rules || table.roomRules)?.seeCardNo;
    for (const player of row.firstGameList) {
      player.seeCardNo = row.seeCardNo;
      player.posType = player.banker ? 1 : 0;
      player.cardTypePokers = structuredClone(player.handPais || []);
      player.handCardListWithLaiZi = table.playMode === 7 ? structuredClone(player.handCardListWithLaiZi || []) : [];
    }
    snapshot.seatChoiceBehavior = { version: 1, playerId: uid, ...seatChoiceActions(table.roomType, hand, uid) };
    return true;
  },
  response({ base, native, seeCardNo, inning }) {
    return { ...base, seeCardNo, dataInfo: native ? structuredClone(native.row) : { currentInningNum: inning, firstGameList: [] } };
  },
});
