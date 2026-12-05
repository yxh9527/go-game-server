import type { ReportCaptureContext } from "../../core/history/user-center-report-types";
import { holdemUserCenterDetail } from "../../../../shared/user-center";
import { captureHoldemReplay } from "../../../../shared/holdem-replay-store";

export function captureReport({ table, players, results, uid, memberFor }: ReportCaptureContext) {
  const hand = table.hand;
  for (const player of players) {
    const source = memberFor(Number(player.uid));
    const hole = Number(player.uid) === uid ? source?.hole || [] : player.showCards?.length ? player.showCards : [-1, -1];
    player.handPais = hole.slice(0, 2);
    player.commonPoker = (hand?.board || []).slice();
    player.cardTypePokers = player.cardTypeInfo?.handCardList?.slice() || [];
    player.posName = source?.posName;
    player.operateList = (hand?.replayActions || []).filter(a => Number(a.uid) === Number(player.uid)).map(a => {
      const { cards, ...action } = a;
      return action;
    });
    player.operateList.push({ gameState: 3, operate: 0, cards: hole.slice(0, 2) });
    for (const [gameState, start, end] of [[5, 0, 3], [7, 3, 4], [9, 4, 5]])
      if (player.commonPoker.length >= end) player.operateList.push({ gameState, operate: 0, cards: player.commonPoker.slice(start, end) });
  }
  return { replay: captureHoldemReplay(table, hand, results, uid), ...holdemUserCenterDetail(players, uid, hand?.board) };
}
