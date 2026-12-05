import type { PlayerPanelDirectory } from "../../core/history/player-panel-types";
import config from "./config";

export const playerPanel = {
  25: { roomName: config.confRoomType, source: "hands", privateCardCount: 3, joinRate: true, raiseRate: true },
} satisfies PlayerPanelDirectory;
