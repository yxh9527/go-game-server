import { defineNativeHistory, nativeListResponse } from "../../core/history/native-history";
import type { ReportCaptureContext } from "../../core/history/user-center-report-types";
import { holdemUserCenterDetail } from "../../../../shared/user-center";
import { captureThreeCardOperations } from "../../core/history/three-card-history";
import config from "./config";

export const nativeHistory = defineNativeHistory({
  roomName: config.confRoomType,
  capture({ events }, { row }) {
    row.excellentGame = events.some(event => event.operationType === 6);
    captureThreeCardOperations(row.firstGameList, events);
    return true;
  },
  page(body) {
    // The client's excellent 0/0 sentinel means the newest excellent hands from
    // the owner's whole bounded room history, not just inning one.
    const excellent = body.excellentGame === true;
    return {
      wholeRoom: excellent,
      ignoreRange: excellent && Number(body.beginNum) === 0 && Number(body.endNum) === 0 && body.inningNum == null,
      recentCount: 20, firstInRange: 20,
      accepts: snapshot => !body.excellentGame || !!snapshot.row.excellentGame,
    };
  },
  response: nativeListResponse,
});

export function captureReport({ players, uid, table }: ReportCaptureContext) {
  return holdemUserCenterDetail(players, uid, table.hand?.board, 3);
}
