import { defineNativeHistory } from "../../core/history/native-history";
import { blackjackPlayerActions } from "../../../../shared/native-player-actions";
import config from "./config";

export const nativeHistory = defineNativeHistory({
  roomName: config.confRoomType,
  single: true,
  capture({ table, hand, uid }, snapshot) {
    const dealer = hand.actionList?.findLast(action => action.banker);
    if (!dealer?.handResults) return false;
    const { row } = snapshot;
    row.firstGameList = row.firstGameList.filter(p => !p.banker).map(p => ({
      ...p, name: p.userName, icon: p.userIcon, banker: false,
      displaySeat: table.playMode ? ([1, 2, 3, 5, 6][p.pos!] ?? "未记录") : p.pos,
      insuranceBet: p.insuranceAmount, handResults: p.handResults || [],
    }));
    row.firstGameList.unshift({
      uid: 0, name: "", icon: "15", banker: true, score: 0, insuranceBet: 0,
      insuranceProfit: 0, handResults: structuredClone(dealer.handResults),
    });
    if (table.playMode) row.bankerSettles = Object.fromEntries(
      ([[1, "normal"], [2, "special"]] as const).map(([type, key]) => [key, {
        bankers: (hand.bankers || []).filter(b => b.bankerType === type).map(b => ({
          uid: b.uid, name: b.entry.name, icon: b.entry.icon, proportion: b.entry.proportion, score: b.score,
        })),
      }]),
    );
    snapshot.blackjackBehavior = { version: 1, playerId: uid, ...blackjackPlayerActions(hand.actionList, uid) };
    return true;
  },
  response({ base, table, latest, native }) {
    return {
      currentInning: latest?.inning || 0, total: base.totalNum,
      gameBackInfo: {
        gameRoomId: table.roomId, gameId: table.roomId, roomTypeName: base.roomTypeName,
        ante: base.ante, playMode: latest?.playMode ?? table.playMode ?? 0,
        inningInfo: [structuredClone(native?.row.firstGameList || [])],
        ...(native?.row.bankerSettles ? { bankerSettles: [structuredClone(native.row.bankerSettles)] } : {}),
      },
    };
  },
});
