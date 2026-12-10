import type { GameRuntime, PlayerSession, RedisCommands } from "../../../shared/types";

const playerCacheTtlSeconds = 20 * 60;
const playerRenewalIntervalMs = 3 * 60 * 1000;
const tokenRenewalIntervalMs = 10 * 60 * 1000;
const maxPlayersPerBatch = 500;
export const sessionAuthToken = Symbol.for("gogame.session.authToken");

type RenewalSession = PlayerSession & {
  userId?: number;
  agentId?: number;
  currency?: string;
  authenticated?: boolean;
  superseded?: boolean;
  inRoom?: boolean;
  hundredInRoom?: boolean;
  [sessionAuthToken]?: string;
};

interface PlayerCacheIdentity {
  userId: number;
  agentId: number;
  currency: string;
}

type RenewalRedis = RedisCommands & { expire?(key: string, seconds: number): Promise<number> };

interface SessionRenewalRuntime {
  registry?: GameRuntime["registry"];
  bus?: { redis?: RenewalRedis | null };
  rpc?: { bus?: { redis?: RenewalRedis | null } };
  log?: { warn?(...values: unknown[]): void; error?(...values: unknown[]): void };
}

const renewPlayerCachesScript = `
local renewed = 0
local missing = 0
local mismatched = 0
for index, key in ipairs(KEYS) do
  local offset = (index - 1) * 3
  local uid = ARGV[offset + 1]
  local agent = ARGV[offset + 2]
  local currency = ARGV[offset + 3]
  local id = redis.call('HGET', key, 'id')
  if not id then
    missing = missing + 1
  elseif id ~= uid or
    redis.call('HGET', key, 'agent_id') ~= agent or
    redis.call('HGET', key, 'currency_type') ~= currency then
    mismatched = mismatched + 1
  elseif redis.call('EXPIRE', key, ARGV[#ARGV]) == 1 then
    renewed = renewed + 1
  else
    missing = missing + 1
  end
end
return {renewed, missing, mismatched}
`;

function sessionIdentity(session: RenewalSession): PlayerCacheIdentity | null {
  const userId = Number(session.userId),
    agentId = Number(session.agentId),
    currency = String(session.currency || "CNY");
  if (
    !Number.isSafeInteger(userId) ||
    userId <= 0 ||
    userId >= 90000000 ||
    !Number.isSafeInteger(agentId) ||
    agentId <= 0 ||
    !/^[A-Z0-9]{1,12}$/.test(currency)
  )
    return null;
  return { userId, agentId, currency };
}

export function rememberSessionAuthToken(session: PlayerSession, token: unknown): void {
  const value = String(token || "");
  if (!value) return;
  Object.defineProperty(session, sessionAuthToken, {
    configurable: true,
    value: value.startsWith("SESSION@") ? value : `SESSION@${value}`,
  });
}

export function createSessionRenewal(host: GameRuntime, clock: () => number = Date.now) {
  const runtime = host as SessionRenewalRuntime,
    lastTokenRenewal = new WeakMap<object, number>();
  let lastPlayerRenewal = 0,
    task: Promise<void> | null = null;

  async function renewToken(session: RenewalSession, now = clock()): Promise<void> {
    if (
      session.authenticated !== true ||
      session.superseded ||
      !session[sessionAuthToken] ||
      now - (lastTokenRenewal.get(session) || 0) < tokenRenewalIntervalMs
    )
      return;
    const redis = runtime.bus?.redis || runtime.rpc?.bus?.redis;
    if (!redis?.expire) return;
    const result = await redis.expire(session[sessionAuthToken]!, playerCacheTtlSeconds);
    lastTokenRenewal.set(session, now);
    if (result !== 1)
      runtime.log?.warn?.("active game session token was not present in Redis", {
        userId: Number(session.userId) || 0,
      });
  }

  async function renewPlayerBatch(
    redis: RedisCommands,
    players: readonly PlayerCacheIdentity[],
  ): Promise<void> {
    const keys = players.map((player) => `player_${player.userId}`),
      args = players.flatMap((player) => [player.userId, player.agentId, player.currency]);
    args.push(playerCacheTtlSeconds);
    const raw = await redis.eval(renewPlayerCachesScript, keys.length, ...keys, ...args);
    const result = Array.isArray(raw) ? raw.map(Number) : [];
    if (result.length !== 3)
      throw new Error("Player cache renewal returned an invalid Redis result");
    const [renewed, missing, mismatched] = result;
    if (missing || mismatched)
      runtime.log?.warn?.("active room player cache renewal was incomplete", {
        renewed,
        missing,
        mismatched,
      });
  }

  async function renewPlayers(sessions: Iterable<PlayerSession>): Promise<void> {
    const redis = runtime.bus?.redis || runtime.rpc?.bus?.redis;
    if (!redis?.eval) return;
    const unique = new Map<string, PlayerCacheIdentity>();
    for (const rawSession of sessions) {
      const session = rawSession as RenewalSession;
      if (
        session.authenticated !== true ||
        session.superseded ||
        (session.inRoom !== true && session.hundredInRoom !== true)
      )
        continue;
      const account = sessionIdentity(session);
      if (account)
        unique.set(JSON.stringify([account.agentId, account.userId, account.currency]), account);
    }
    const players = [...unique.values()];
    for (let start = 0; start < players.length; start += maxPlayersPerBatch)
      await renewPlayerBatch(redis, players.slice(start, start + maxPlayersPerBatch));
  }

  function tick(): Promise<void> {
    if (task) return task;
    const now = clock(),
      sessions = runtime.registry?.sessions;
    const renewal = (async () => {
      if (sessions) {
        await Promise.all(
          [...sessions.values()].map((session) =>
            renewToken(session as RenewalSession, now).catch((error: unknown) =>
              runtime.log?.warn?.("active game session token renewal failed", {
                userId: Number(session.userId) || 0,
                message: (error as { message?: unknown }).message,
              }),
            ),
          ),
        );
      }
      if (now - lastPlayerRenewal >= playerRenewalIntervalMs) {
        lastPlayerRenewal = now;
        try {
          await renewPlayers(sessions?.values() || []);
        } catch (error: unknown) {
          runtime.log?.error?.("active room player cache renewal failed", {
            message: (error as { message?: unknown }).message,
          });
        }
      }
    })();
    task = renewal;
    renewal.finally(() => {
      if (task === renewal) task = null;
    });
    return renewal;
  }

  return { tick };
}
