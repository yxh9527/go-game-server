import type { PlayerPanelDirectory } from "../../core/history/player-panel-types";
import config from "./config";

export const playerPanel = {
  19: { roomName: config.confRoomType, source: "reports", privateCardCount: 2, boardCardCount: 5 },
} satisfies PlayerPanelDirectory;
