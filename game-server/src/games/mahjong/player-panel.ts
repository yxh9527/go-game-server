import { parseList } from "../../../../shared/player-panel";
import type { PanelEnd, PlayerPanelDirectory, PlayerPanelProjection } from "../../core/history/player-panel-types";
import { invalidPanelTotals, panelCount, panelPercent } from "../../core/history/player-panel-behavior";
import config, { mahjongFamily } from "./config";

function captureEnd(result: unknown): PanelEnd {
  const source = result as PanelEnd | null | undefined;
  const end: PanelEnd = {};
  for (const key of ["winUid", "last5Cards", "fanjiangCards", "addFanCard", "winHuTypes", "drawCardUid", "drawCard", "finalHuBranchMap"] as const)
    if (source?.[key] !== undefined) end[key] = structuredClone(source[key]);
  return end;
}

const rules = {
  source: "hands",
  captureEnd,
  finishRow(row, record) {
    let stored: unknown = record.detail?.gameEndData;
    if (typeof stored === "string") {
      try { stored = JSON.parse(stored); } catch { stored = undefined; }
    }
    // Final settlement has released these Mahjong hands publicly.
    const result = row.innerPlayerList.map(p => ({ ...p,
      handCards: parseList(p.handCards), groupCards: parseList(p.groupCards),
    }));
    const end = { ...captureEnd(stored), ...record.end };
    if (end.winUid === undefined) {
      let best = 0;
      end.winUid = 0;
      for (const p of result) if (p.score !== undefined && p.score > best) {
        end.winUid = p.uid;
        best = p.score;
      }
    }
    end.finalHuBranchMap ||= Object.fromEntries(result.map(p => [p.uid, {
      huOperateCode: p.finalHuInfo?.huOperateCode || 0, huTypeList: p.finalHuInfo?.huTypeList || [],
    }]));
    row.gameEndData = JSON.stringify({ ...end, resultList: result, playerList: result });
  },
  behavior({ clientDiscardHands, serverDiscardHands }, { total, known, voluntary, raised }) {
    if (voluntary !== 0 || raised !== 0 || !panelCount(clientDiscardHands, known) || !panelCount(serverDiscardHands, known))
      throw invalidPanelTotals("麻将出牌来源统计数据源暂不可用");
    if (known !== total) return {};
    return { clientDiscardHands, clientDiscardPercent: panelPercent(clientDiscardHands, total),
      serverDiscardHands, serverDiscardPercent: panelPercent(serverDiscardHands, total) };
  },
} satisfies Omit<PlayerPanelProjection, "roomName">;

export const playerPanel: PlayerPanelDirectory = Object.fromEntries(
  config.roomTypes.map(type => [type, { ...rules, roomName: mahjongFamily(type) }]),
);
