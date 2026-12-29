// A round can produce multiple player reports, a room replay and a proof.
// Keep one timestamp on the resident table, even across module reloads.
const key = Symbol.for("gogame.round-end-time");
export function roundEndTime(table: object, inning: number | undefined): number {
  if (!inning) return Date.now();
  const current = (table as { [key]?: { inning: number; time: number } })[key];
  if (current?.inning === inning) return current.time;
  const time = Date.now();
  Object.defineProperty(table, key, { configurable: true, value: { inning, time } });
  return time;
}
