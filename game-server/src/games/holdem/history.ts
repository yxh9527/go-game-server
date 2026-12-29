import { roundEndTime } from "../../../../shared/round-time";
import type { ReportCaptureContext } from "../../core/history/user-center-report-types";
import { holdemUserCenterDetail } from "../../../../shared/user-center";
import { captureHoldemReplay } from "../../../../shared/holdem-replay-store";
import { holdemInsurance, totalPremium } from "../../../../shared/holdem-insurance";
import type { ReplayFormatTable, StoredReplayHand } from "../../../../shared/types";
import type { HoldemHand, HoldemResult, HoldemTable } from "./types";
import { userInfoOf } from "../../core/room/member";

const roomHistoryTtlMs = 8 * 60 * 60 * 1000;

export function pruneRoomHistory(table: ReplayFormatTable, now = Date.now()): void {
  const cutoff = now - roomHistoryTtlMs;
  table.history = (table.history || []).filter((entry) => {
    const endedAt = Number(entry.innerEndTime);
    return !Number.isFinite(endedAt) || endedAt >= cutoff;
  });
}

export function recordRoomHistory(
  table: HoldemTable,
  hand: HoldemHand,
  results: readonly HoldemResult[],
  now = roundEndTime(table, table.currentInning),
): void {
  const participants = hand.participants || hand.statsPlayers || table.members;
  const firstGameList = participants
    .filter((member) => Array.isArray(member.hole) && member.hole.length > 0)
    .map((member) => {
      const result = results.find((row) => Number(row.uid) === Number(member.uid));
      const userInfo = userInfoOf(member);
      const visibleHoles =
        result?.showCards?.length === 2 ? result.showCards.slice(0, 2) : [-1, -1];
      return {
        uid: member.uid,
        userName: member.name,
        userIcon: userInfo.icon,
        userInfo: { uid: Number(member.uid), name: userInfo.name, icon: userInfo.icon },
        pos: member.pos,
        posName: member.posName,
        openingPoint: member.openingPoint,
        score: result?.score || 0,
        isWin: Boolean(result?.isWin),
        ...holdemInsurance(result),
        cardTypeId: result?.cardTypeId || 0,
        cardTypeInfo: result?.cardTypeInfo,
        cards: [...visibleHoles, ...hand.board],
        handPais: visibleHoles,
        showCards: visibleHoles,
        commonPoker: hand.board.slice(),
        operateList: hand.replayActions
          .filter((action) => Number(action.uid) === Number(member.uid))
          .map(({ cards, ...action }) => action),
      };
    });
  const row: StoredReplayHand = {
    innerEndTime: now,
    gameRoomId: table.roomId,
    currentInningNum: table.currentInning,
    smallBlind: table.smallBlind,
    bigBlind: table.bigBlind,
    initialBet: hand.initialBet ?? table.initialBet ?? table.bigBlind,
    playMode: hand.playMode ?? 0,
    pot: hand.pot,
    forceShowCard: false,
    firstGameList,
    secondGameList: [],
    roundEvents: hand.replayEvents.map(({ cards, board, ...event }) => ({
      ...event,
      ...(Array.isArray(board) ? { board: board.slice(0, 5) } : {}),
      ...(Array.isArray(cards) ? { board: cards.slice(2, 7) } : {}),
    })),
  };
  const history = (table.history ||= []);
  history.push(row);
  pruneRoomHistory(table, now);
}

export function captureReport({ table, players, results, uid, memberFor }: ReportCaptureContext) {
  const hand = table.hand;
  for (const player of players) {
    const source = memberFor(Number(player.uid));
    const hole =
      Number(player.uid) === uid
        ? source?.hole || []
        : player.showCards?.length
          ? player.showCards
          : [-1, -1];
    player.handPais = hole.slice(0, 2);
    player.commonPoker = (hand?.board || []).slice();
    player.cardTypePokers = player.cardTypeInfo?.handCardList?.slice() || [];
    player.posName = source?.posName;
    player.operateList = (hand?.replayActions || [])
      .filter((a) => Number(a.uid) === Number(player.uid))
      .map((a) => {
        const { cards, ...action } = a;
        return action;
      });
    player.operateList.push({ gameState: 3, operate: 0, cards: hole.slice(0, 2) });
    for (const [gameState, start, end] of [
      [5, 0, 3],
      [7, 3, 4],
      [9, 4, 5],
    ])
      if (player.commonPoker.length >= end)
        player.operateList.push({
          gameState,
          operate: 0,
          cards: player.commonPoker.slice(start, end),
        });
  }
  // Only persist the viewer's quoted limit and purchase. Never serialize
  // offers for other seats or the hidden card data used to price them.
  const offer = hand?.insurance?.offers.get(uid);
  const purchase = hand?.insurance?.purchases.get(uid);
  return {
    replay: captureHoldemReplay(table, hand, results, uid),
    pot: hand?.pot ?? 0,
    totalInsurance: totalPremium(results),
    ...(offer ? { insurePot: offer.fullPool } : {}),
    ...(purchase ? {
      insuranceBet: purchase.amount,
      insuranceProfit: purchase.profit,
      insuranceHit: purchase.hit,
    } : {}),
    ...holdemUserCenterDetail(players, uid, hand?.board),
  };
}
