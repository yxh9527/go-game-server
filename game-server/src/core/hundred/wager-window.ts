import { SEND } from "../../messages";

// Server-only ordering; no clock precision, client timestamp or protocol field is involved.
const opened = Symbol("hundred betting window"), received = Symbol("wager receipt window");
let generation = 0;
export const currentWagerWindow = () => generation;

export function openWagerWindow<T extends object>(table: T): T {
  Object.assign(table, { [opened]: ++generation });
  return table;
}

export function markReceivedWager(id: number, payload: unknown, window: number): void {
  if ((id === SEND.BET || id === SEND.MB_ROOM_BET_REQ) && payload && typeof payload === "object")
    Object.assign(payload, { [received]: window }); // Retained by the multi-room request spread.
}

export function predatesWagerWindow(table: object, request: object): boolean {
  return received in request && typeof request[received] === "number" &&
    opened in table && typeof table[opened] === "number" && request[received] < table[opened];
}
