import type { NativeHistoryAction, NativeHistoryPlayer } from "../../../../shared/native-history-types";

/** Golden Flower and Sanguo both display a deal followed by the seat's accepted actions. */
export function captureThreeCardOperations(players: NativeHistoryPlayer[], events: NativeHistoryAction[]) {
  for (const player of players) {
    player.posName ??= String(Number(player.pos) + 1);
    player.posType = Number(player.pos) + 1;
    player.cardTypePokers = structuredClone(player.handPais || []);
    player.operateList = [
      { operate: 0, gameState: 3, cards: structuredClone(player.handPais || []), bet: 0 },
      ...events.filter(event => Number(event.uid) === Number(player.uid))
        .map(event => ({ ...event, operate: event.operationType })),
    ];
  }
}
