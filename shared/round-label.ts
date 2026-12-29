import { browserFunctionSource } from "./browser-function-source";

// Serialized for the hall and native clients. Never convert the assembled ID to a number.
function roundLabel(
  room: string | number,
  inning: number | string,
  row?: { publicRoundId?: string; serialFull?: string },
) {
  if (row?.publicRoundId) return row.publicRoundId;
  const suffix = row?.serialFull || Number(inning);
  if (!room || (!row?.serialFull && (!Number.isSafeInteger(suffix) || Number(suffix) <= 0)))
    return room;
  return String(room) + suffix;
}

const source = browserFunctionSource(roundLabel);
export function roundIdExpression(room: string, inning: string, row: string) {
  return "(" + source + ")(" + room + "," + inning + "," + row + ")";
}
