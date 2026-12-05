import { defineNativeHistory } from "../../core/history/native-history";
import { arrangementChoiceActions } from "../../../../shared/native-player-actions";
import config from "./config";

export const nativeHistory = defineNativeHistory({
  roomName: config.confRoomType,
  single: true,
  capture({ hand, table, uid }, snapshot) {
    snapshot.row.compareResult = structuredClone(hand.comparison);
    snapshot.row.horseCardPosition = 26;
    snapshot.row.playMode = table.playMode;
    snapshot.arrangementBehavior = { version: 1, playerId: uid, ...arrangementChoiceActions(hand, uid) };
    return true;
  },
  response({ base, native }) {
    return { ...base, dataInfo: native ? structuredClone(native.row) : null };
  },
});
