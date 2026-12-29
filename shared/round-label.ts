import { browserFunctionSource } from "./browser-function-source";

// Serialized for the hall and native clients. Never convert the assembled ID to a number.
function roundLabel(
  room: string | number,
  inning: number | string,
  row?: { innerEndTime?: number; endTime?: number; endedAt?: number; serialFull?: string },
) {
  const suffix = row?.serialFull || Number(inning);
  if (!room || (!row?.serialFull && (!Number.isSafeInteger(suffix) || Number(suffix) <= 0)))
    return room;
  const ms = Number(row?.innerEndTime || row?.endTime || row?.endedAt);
  const seconds = Math.trunc(ms >= 1e12 ? ms / 1000 : ms);
  return String(room) + (seconds >= 1e9 && seconds < 1e10 ? seconds : "") + suffix;
}

const source = browserFunctionSource(roundLabel);
export function roundIdExpression(room: string, inning: string, row: string) {
  return "(" + source + ")(" + room + "," + inning + "," + row + ")";
}
