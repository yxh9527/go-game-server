import type { RedisCommands } from "./types";

// Same script and key layout as app/entity/round_number.go. Either the game
// server or the ES writer may arrive first. All keys use one Redis cluster slot.
const script = `local result = {}
for i = 2, #KEYS do
  local value = redis.call('GET', KEYS[i])
  if not value then
    value = redis.call('INCR', KEYS[1])
    if value > 99999999 then
      value = 0
      redis.call('SET', KEYS[1], '0')
    end
    redis.call('SET', KEYS[i], value, 'EX', 86400)
  end
  result[i - 1] = tostring(value)
end
return result`;

export async function allocatePublicRound(
  redis: Pick<RedisCommands, "eval">,
  room: number,
  identity: string,
) {
  const prefix = "gogame:{public-round}:";
  // Bound the wait on a disconnected shared Redis connection.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Redis public round timeout")), 2000);
  });
  try {
    const values = await Promise.race([
      redis.eval(script, 2, prefix + "counter", prefix + identity),
      timeout,
    ]);
    if (!Array.isArray(values) || values.length !== 1 || !/^(?:0|[1-9]\d{0,7})$/.test(String(values[0])))
      throw new Error("Invalid Redis public round number");
    return String(room) + values[0];
  } finally {
    clearTimeout(timer);
  }
}

// The table survives a gameplay reload. Neither this binding nor its
// pending request belongs in client frames, wallet snapshots or replay JSON.
const binding = Symbol.for("gogame.public-round.binding");
const current = Symbol.for("gogame.public-round.current");
interface PublicRound {
  inning: number;
  id?: string;
  ready: Promise<string | undefined>;
}
interface NumberedTable {
  [binding]?: (inning: number) => Promise<string | undefined>;
  [current]?: PublicRound;
}

export function bindPublicRounds(table: object, allocate: NonNullable<NumberedTable[typeof binding]>) {
  Object.defineProperty(table, binding, { value: allocate, configurable: true });
}

export function openedRound(table: object, inning: number): PublicRound | undefined {
  const round = (table as NumberedTable)[current];
  return round?.inning === inning ? round : undefined;
}

export function beginPublicRound(table: object, inning: number) {
  const allocate = (table as NumberedTable)[binding];
  if (!allocate || !Number.isSafeInteger(inning) || inning < 1 || openedRound(table, inning)) return;
  const round: PublicRound = { inning, ready: allocate(inning) };
  Object.defineProperty(table, current, { value: round, configurable: true });
  void round.ready.then((id) => { round.id = id; });
}

export function publicRoundFields(row?: object | null) {
  return row && "publicRoundId" in row && typeof row.publicRoundId === "string"
    ? { publicRoundId: row.publicRoundId }
    : {};
}
