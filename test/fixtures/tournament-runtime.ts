import type { GameRuntime } from "../../shared/types";
import { createRegistry } from "../../game-server/src/registry";

export function tournamentRuntime() {
  const events = [],
    secret = "isolated-tournament";
  let at = Date.now();
  const runtime: GameRuntime = {
    env: "prod",
    config: { match_control_secret: secret, tournament_cleanup_delay_ms: 0 },
    clock: () => at,
    registry: createRegistry(),
    rpc: { lobby: { getMatch: async () => ({ agent_id: 7, state: 2 }) } },
    log: { error() {} },
  };
  const game = {
    kind: "normal" as const,
    id: "holdem",
    config: { maxPeople: 9 },
    createTable(roomId, roomType, cfg) {
      return {
        roomId,
        roomType,
        cfg,
        gameId: "holdem",
        kind: "normal",
        members: [],
        observers: [],
        phase: "idle",
        currentInning: 0,
        startAt: 0,
        userCenterReportsReady: () => true,
      };
    },
    queueStart(table) {
      table.phase = "starting";
      table.startAt = 0;
    },
    roomInfo: (table) => ({ roomId: table.roomId }),
    watch() {},
  };
  const io = (table) => ({
    broadcast: (id, data) => events.push({ roomId: table.roomId, id, data }),
    send: (ws, id, data) => events.push({ ws, id, data }),
    sendUser: (uid, id, data) => events.push({ uid, id, data }),
    forEachPlayer() {},
  });
  const start = () => ({
    action: "start",
    agentId: 7,
    matchId: 99,
    config: {
      initPoint: 100,
      startedAt: at,
      lateSeconds: 120,
      rebuyLimit: 1,
      levels: [
        { min: 5, max: 10, bet: 0, interval: 60 },
        { min: 10, max: 20, bet: 0, interval: 0 },
      ],
    },
    players: [
      { uid: 42, name: "one", point: 100 },
      { uid: 43, name: "two", point: 100 },
    ],
  });
  return {
    runtime,
    game,
    io,
    events,
    secret,
    start,
    get at() {
      return at;
    },
    advance(ms) {
      at += ms;
    },
    close() {
      clearInterval(runtime.tournamentIdempotency?.timer);
    },
  };
}
