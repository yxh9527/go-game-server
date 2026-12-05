import type { PlayerPanelDirectory } from "../../core/history/player-panel-types";
import { invalidPanelTotals, panelCount, panelPercent } from "../../core/history/player-panel-behavior";
import config from "./config";

export const playerPanel = {
  31: {
    roomName: config.confRoomType,
    source: "hands",
    joinRate: true,
    dealerResults(table) {
      return structuredClone(table.hand?.actionList?.findLast(action => action.banker)?.handResults ?? []);
    },
    finishRow(row, record) {
      if (record.dealerResults?.length)
        row.innerPlayerList.unshift({ uid: 0, name: "", icon: "15", banker: true, score: 0,
          handResults: structuredClone(record.dealerResults) });
    },
    behavior({ doubleHands, splitHands, insuranceBuyHands }, { total, known, voluntary, raised }) {
      if (raised !== 0 || !panelCount(doubleHands, known) || !panelCount(splitHands, known) ||
          !panelCount(insuranceBuyHands, known))
        throw invalidPanelTotals("二十一点动作统计数据源暂不可用");
      if (known !== total) return {};
      return {
        manualBetHands: voluntary, manualBetPercent: panelPercent(voluntary, total),
        doubleHands, doublePercent: panelPercent(doubleHands, total),
        splitHands, splitPercent: panelPercent(splitHands, total),
        insuranceBuyHands, insuranceBuyPercent: panelPercent(insuranceBuyHands, total),
      };
    },
  },
} satisfies PlayerPanelDirectory;
