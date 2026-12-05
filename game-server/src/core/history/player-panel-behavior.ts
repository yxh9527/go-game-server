import type { PlayerPanelProjection } from "./player-panel-types";

export const panelPercent = (count: number, total: number) =>
  total ? Math.round((count / total) * 10000) / 100 : 0;

export const panelCount = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;

export const invalidPanelTotals = (message: string) => Object.assign(new Error(message), { status: 503 });

// Both betting-choice games count manual bets against opportunities, not hands.
export function betChoiceTotals(hasGrab: boolean): NonNullable<PlayerPanelProjection["behavior"]> {
  return (totals, { total, known, voluntary, raised }) => {
    const { betOpportunityHands: opportunities, aboveMinimumBetHands: above,
      manualGrabHands: grab, positiveGrabHands: positive } = totals;
    if (raised !== 0 || !panelCount(opportunities, known) || opportunities < voluntary ||
        !panelCount(above, voluntary) || !panelCount(grab, known) || !panelCount(positive, grab) ||
        (!hasGrab && (opportunities !== known || grab !== 0 || positive !== 0)))
      throw invalidPanelTotals("座位游戏动作统计数据源暂不可用");
    if (known !== total) return {};
    return {
      betOpportunityHands: opportunities,
      manualBetHands: voluntary, manualBetPercent: panelPercent(voluntary, opportunities),
      aboveMinimumBetHands: above, aboveMinimumBetPercent: panelPercent(above, opportunities),
      ...(hasGrab ? {
        manualGrabHands: grab, manualGrabPercent: panelPercent(grab, total),
        positiveGrabHands: positive, positiveGrabPercent: panelPercent(positive, total),
      } : {}),
    };
  };
}
