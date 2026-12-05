import { defineNativeHistory, nativeListResponse } from "../../core/history/native-history";
import { seatChoiceActions } from "../../../../shared/native-player-actions";
import { captureThreeCardOperations } from "../../core/history/three-card-history";
import config from "./config";

export const nativeHistory = defineNativeHistory({
  roomName: config.confRoomType,
  capture({ events, table, hand, uid }, snapshot) {
    captureThreeCardOperations(snapshot.row.firstGameList, events);
    snapshot.seatChoiceBehavior = { version: 1, playerId: uid, ...seatChoiceActions(table.roomType, hand, uid) };
    return true;
  },
  response: nativeListResponse,
});
