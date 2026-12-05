import type { PlayerPanelDirectory } from "../../core/history/player-panel-types";
import { invalidPanelTotals, panelCount, panelPercent } from "../../core/history/player-panel-behavior";
import config from "./config";

export const playerPanel = {
  27: {
    roomName: config.confRoomType,
    source: "hands",
    behavior({ clientArrangementHands: submitted, extendedArrangementHands: extended }, { total, known, voluntary, raised }) {
      if (voluntary !== 0 || raised !== 0 || !panelCount(submitted, known) || !panelCount(extended, known))
        throw invalidPanelTotals("十三水理牌统计数据源暂不可用");
      if (known !== total) return {};
      return {
        clientArrangementHands: submitted, clientArrangementPercent: panelPercent(submitted, total),
        serverArrangementHands: total - submitted, serverArrangementPercent: panelPercent(total - submitted, total),
        extendedArrangementHands: extended, extendedArrangementPercent: panelPercent(extended, total),
      };
    },
  },
} satisfies PlayerPanelDirectory;
