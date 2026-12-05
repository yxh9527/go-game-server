import type { PlayerPanelDirectory } from "../../core/history/player-panel-types";
import { betChoiceTotals } from "../../core/history/player-panel-behavior";
import config from "./config";

export const playerPanel = {
  24: { roomName: config.confRoomType, source: "hands", behavior: betChoiceTotals(true) },
} satisfies PlayerPanelDirectory;
