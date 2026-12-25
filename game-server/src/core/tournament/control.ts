import type {
  TournamentGameConfig,
  TournamentGamePlayer,
  TournamentGameMember,
  TournamentGameTable,
  TournamentGameMatch,
  TournamentGamePlacement,
  TournamentGameCheckpoint,
  TournamentGamePayload,
  TournamentGameState,
  TournamentGameIoOf,
  TournamentGameRelease,
  TournamentGameRuntime,
  TournamentGameSocket,
  TournamentDevSecret,
  TournamentDevPayment,
  TournamentDevIoOf,
  TournamentGameError,
} from "./types";
import type {
  TournamentClockMatch,
  GameRuntime,
  RoomState,
  PlayerSession,
} from "../../../../shared/types";
import { randomUUID } from "node:crypto";
import {
  normalizeGameServers,
  selectGameServer,
  gameServerSlot,
} from "../../../../shared/game-server-routing";
import {
  normalizeTournamentLevels,
  blindAt,
  updateTournamentClock,
  tournamentRestSeconds,
  resumeTournamentClock,
} from "../../../../shared/tournament-blinds";
import { verifyControl, controlError } from "../../../../shared/tournament-control";
import {
  createTournamentIdempotency,
  tournamentRequestKey,
} from "../../../../shared/tournament-idempotency";
import { validateTournamentFinalRanks } from "../../../../shared/tournament-ranking";
import { lateRegistrationOpen } from "../../../../shared/tournament-registration";
import { bindRoomGame } from "../../game-release";
import { PUSH } from "../../messages";

export async function createTournamentControl(
  rawRuntime: GameRuntime,
  selectGame: () => TournamentGameRelease,
  ioOf: TournamentGameIoOf,
) {
  const runtime = rawRuntime as unknown as TournamentGameRuntime;
  const dedup = createTournamentIdempotency(runtime as unknown as GameRuntime);
  // The development secret and wallet live in cache/, outside production deployments.
  const secret =
    runtime.config?.match_control_secret ||
    (runtime.env === "dev"
      ? (
          ((await import("../../../../cache/match/control")) as unknown as TournamentDevSecret)
        ).devControlSecret
      : "");
  const resident = (runtime.tournamentRooms ||= {
    matches: new Map<string, TournamentGameMatch>(),
    nextRoomId: 81000000,
  });
  resident.tombstones ||= new Map<string, { expiresAt: number }>();
  resident.processId ||= randomUUID();
  const payment =
    runtime.env === "dev"
      ? (
          ((await import("../../../../cache/match/wallet")) as unknown as TournamentDevPayment)
        ).createDevTournamentWallet(
          runtime as unknown as GameRuntime,
          ioOf as unknown as TournamentDevIoOf,
        )
      : null;
  const keyOf = (agent: number, id: number) => agent + ":" + id;
  const now = () => runtime.clock?.() ?? Date.now();
  function tombstone(agentId: number, matchId: number) {
    const key = keyOf(agentId, matchId),
      entry = resident.tombstones!.get(key);
    if (entry && entry.expiresAt <= now()) {
      resident.tombstones!.delete(key);
      return null;
    }
    return entry;
  }
  function rememberClosed(agentId: number, matchId: number) {
    const key = keyOf(agentId, matchId);
    if (!tombstone(agentId, matchId)) resident.tombstones!.set(key, { expiresAt: now() + 3600000 });
  }
  function assertNotClosed(p: TournamentGamePayload) {
    if (tombstone(p.agentId, p.matchId))
      throw Object.assign(controlError(409, "比赛已作废或回收，拒绝迟到开桌"), {
        reason: "MATCH_STATE_LOST",
      });
  }
  // Final competition results are persisted by match; per-hand reports are disabled.
  const reportsReady = (..._extra: unknown[]) => true;
  function revivalWindow(m: TournamentGameMatch) {
    return lateRegistrationOpen(
      {
        state: 2,
        start_time: m.config.startedAt,
        delay_register_level: m.config.lateLevel,
        delay_register_time: m.config.lateSeconds,
      },
      { ...m.clock, ...blindAt(m.config, now(), m.clock) },
      now(),
    );
  }
  function canWaitForReentry(m: TournamentGameMatch) {
    return (
      Number(m.config.rebuyLimit) > 0 &&
      revivalWindow(m) &&
      m.roster.some(
        (uid) =>
          !m.tables.some((t) => t.members.some((p) => p.uid === uid && p.point > 0)) &&
          (m.reentries?.get(uid) || 0) < m.config.rebuyLimit!,
      )
    );
  }
  const cleanupDelay = Number(runtime.config?.tournament_cleanup_delay_ms ?? 60000);
  if (!Number.isSafeInteger(cleanupDelay) || cleanupDelay < 0 || cleanupDelay > 3600000)
    throw controlError(400, "比赛回收等待时间无效");
  function syncClock(m: TournamentGameMatch) {
    const previous = m.clock?.waitingIndex,
      wasResting = m.clock?.restUntil,
      previousPause = m.clock?.autoPauseIndex;
    const clock = updateTournamentClock(
      (m.config.distributed
        ? { ...m, tables: [...m.tables, { hand: {}, phase: "playing", mtt: { closed: false } }] }
        : m) as TournamentClockMatch,
      now(),
    );
    if (clock.autoPauseIndex != null && clock.autoPauseIndex !== previousPause)
      m.pauseVersion = (m.pauseVersion || 0) + 1;
    if (clock.waitingIndex != null && previous !== clock.waitingIndex)
      for (const t of m.tables) ioOf(t).broadcast(20013);
    if (clock.restUntil != null && clock.restUntil !== wasResting)
      for (const t of m.tables) ioOf(t).broadcast(20014, tournamentRestSeconds(clock, now()));
    return clock;
  }
  function snapshot(m: TournamentGameMatch) {
    if (m.tables.some((table: TournamentGameTable) => table.mtt?.fault))
      throw Object.assign(controlError(503, "比赛桌发生异常，禁止继续牌局"), {
        reason: "MATCH_STATE_LOST",
      });
    const clock = syncClock(m);
    const reportingPending = !reportsReady(m);
    const { nextUpBlindTime, ...blind } = blindAt(m.config, now(), clock);
    return {
      processId: resident.processId,
      gameRelease: m.release.id,
      gameServerId: String(runtime.config?.game_server_instance_id || ""),
      rebuyLimit: Number(m.config.rebuyLimit || 0),
      revision: m.revision || 0,
      tables: m.tables
        .filter((t) => !t.mtt.closed)
        .map((t) => ({
          match_id: m.id,
          room_id: t.roomId,
          room_index: t.mtt.index,
          player_nums: t.members.filter((p) => p.point > 0).length,
          players: t.members.map((p) => p.uid),
        })),
      players: m.tables.flatMap((t) =>
        t.members.map((p) => ({
          uid: p.uid,
          point: p.point,
          openingPoint: p.openingPoint ?? p.point,
          roomId: t.roomId,
        })),
      ),
      clock: {
        ...blind,
        restUntil: clock.restUntil || 0,
        waitingForRest: clock.waitingIndex != null && !clock.restUntil,
        pauseRequested: Boolean(clock.pauseRequested),
        pauseAt: clock.pauseAt ?? null,
        registrationDelayMs: clock.registrationDelayMs || 0,
        pauseVersion: m.pauseVersion || 0,
        autoPauseIndex: clock.autoPauseIndex ?? null,
        completedPauseIndex: clock.completedPauseIndex ?? -1,
      },
      waitingForReentry: Boolean(m.waitingForReentry && canWaitForReentry(m)),
      reportingPending,
      checkpointReady: m.tables.every(
        (t) => !t.hand && t.phase !== "playing" && (t.mtt.closed || now() >= t.startAt),
      ),
      tableStates: m.tables.map((t) => ({
        roomId: t.roomId,
        handActive: Boolean(t.hand),
        phase: t.phase,
        startAt: t.startAt,
        closed: Boolean(t.mtt.closed),
      })),
      ready:
        !reportingPending &&
        !clock.pauseRequested &&
        clock.waitingIndex == null &&
        m.tables.every(
          (t) =>
            !t.hand &&
            t.phase !== "playing" &&
            (t.mtt.closed || (t.mtt.paused && now() >= t.startAt)),
        ),
      finished: Boolean(m.finished),
    };
  }
  function start(body: TournamentGamePayload, release: TournamentGameRelease) {
    const { agentId, matchId, config, players } = body,
      key = keyOf(agentId, matchId);
    const old = resident.matches.get(key);
    if (old) {
      if (JSON.stringify(old.roster) !== JSON.stringify(players.map((p) => p.uid)))
        throw controlError(409, "比赛分桌请求与原报名名单冲突");
      return snapshot(old);
    }
    if (
      !config ||
      !Array.isArray(config.levels) ||
      !config.levels.length ||
      !Array.isArray(players) ||
      players.length < 2 ||
      players.length > 5000
    )
      throw controlError(400, "比赛人数或配置无效");
    try {
      config.levels = normalizeTournamentLevels(config.levels);
    } catch (error) {
      throw controlError(400, (error as TournamentGameError).message!);
    }
    if (!Number.isSafeInteger(config.startedAt) || config.startedAt < 0)
      throw controlError(400, "比赛开赛时钟无效");
    if (
      config.rebuyLimit != null &&
      (!Number.isSafeInteger(config.rebuyLimit) || config.rebuyLimit < 0 || config.rebuyLimit > 100)
    )
      throw controlError(400, "比赛复活次数无效");
    const ids = new Set<number>();
    for (const p of players) {
      if (
        !Number.isSafeInteger(p.uid) ||
        p.uid <= 0 ||
        ids.has(p.uid) ||
        !Number.isSafeInteger(p.point) ||
        p.point <= 0 ||
        p.point !== config.initPoint
      )
        throw controlError(400, "比赛初始积分或玩家名单无效");
      ids.add(p.uid);
    }
    const level = config.levels[0];
    if (
      !Number.isSafeInteger(level.min) ||
      level.min <= 0 ||
      !Number.isSafeInteger(level.max) ||
      level.max < level.min ||
      !Number.isSafeInteger(level.bet) ||
      level.bet < 0
    )
      throw controlError(400, "比赛盲注无效");
    const { game } = release,
      count = Math.ceil(players.length / game.config.maxPeople),
      groups = Array.from({ length: count }, (): TournamentGamePlayer[] => []);
    players.forEach((p, i) => groups[i % count].push(p));
    const m: TournamentGameMatch = {
      id: matchId,
      agentId,
      release,
      config,
      roster: players.map((p) => p.uid),
      reentries: new Map(),
      tables: [],
      revision: 0,
      clock: { delayMs: 0, completedRestIndex: -1 },
    };
    // Validate the entire roster before allocating any real table or chair.
    for (const [index, group] of groups.entries()) {
      const table = allocateTable(m, index);
      table.members = group.map((p, pos) => ({
        uid: p.uid,
        name: p.name,
        icon: p.icon,
        point: p.point,
        pos,
        state: 1,
        bot: false,
        lastOperation: 0,
        totalBet: 0,
        streetBet: 0,
        dealer: false,
        clubId: 0,
      }));
      table.standby = false;
      game.queueStart(table as unknown as RoomState);
    }
    resident.matches.set(key, m);
    return snapshot(m);
  }
  function allocateTable(m: TournamentGameMatch, index: number, assignedRoomId?: number) {
    const { game } = m.release,
      level = blindAt(m.config, now(), m.clock);
    const nodes = normalizeGameServers(runtime.config || {}),
      slot = gameServerSlot(runtime.config || {}).slot;
    const stride = nodes.length;
    resident.nextRoomId += (slot - ((resident.nextRoomId - 81000000) % stride) + stride) % stride;
    while ([...runtime.registry.tables.values()].some((t) => t.roomId === resident.nextRoomId))
      resident.nextRoomId += stride;
    const roomId = assignedRoomId ?? resident.nextRoomId;
    resident.nextRoomId += stride;
    if (runtime.registry.getTable(roomId, m.agentId, game.id))
      throw controlError(409, "比赛桌身份已存在");
    const table = game.createTable(roomId, 101, {
      room_type: 101,
      play_mode: 0,
      small_blind: level.smallBlind,
      big_blind: level.bigBlind,
      initial_bet: level.ante,
      ante: level.ante,
      carry_min: 0,
      force_show_card: m.config.forceShowCard ? 1 : 0,
      game_room_config_id: 0,
    }) as unknown as TournamentGameTable;
    bindRoomGame(table, game);
    table.agentId = m.agentId;
    table.mtt = {
      id: m.id,
      index: index + 1,
      level: level.index,
      config: m.config,
      clock: m.clock,
      paused: false,
    };
    runtime.registry.setTable(table.roomId, table, m.agentId, game.id);
    m.tables.push(table);
    return table;
  }
  // 只在结算检查点同步更新整批桌。保留席位、积分、赛事时钟与已确认的手牌结果。
  function bindNextHand(m: TournamentGameMatch, release: TournamentGameRelease) {
    if (m.release.game !== release.game) {
      for (const table of m.tables) {
        table.config = release.game.config;
        bindRoomGame(table, release.game);
      }
    }
    m.release = release;
  }
  function advance(m: TournamentGameMatch, body: TournamentGamePayload) {
    // Lost acknowledgments and repeated scheduler calls may not apply a checkpoint twice.
    if (Number(body.revision) < m.revision) return snapshot(m);
    if (Number(body.revision) !== m.revision || !snapshot(m).ready)
      throw controlError(409, "比赛牌局尚未全部结算");
    const admissions = body.admissions || [],
      seen = new Set();
    if (
      !Array.isArray(admissions) ||
      m.finished ||
      m.roster.length + admissions.filter((p) => !p.reentry).length > 5000
    )
      throw controlError(409, "晚报名分桌名单无效");
    for (const p of admissions) {
      if (
        !Number.isSafeInteger(p.uid) ||
        p.uid <= 0 ||
        seen.has(p.uid) ||
        p.point !== m.config.initPoint ||
        !Number.isSafeInteger(p.point) ||
        p.point <= 0 ||
        typeof p.key !== "string" ||
        !p.key.startsWith(`match:${m.agentId}:${m.id}:${p.uid}:`)
      )
        throw controlError(400, "晚报名积分或报名凭证无效");
      if (p.reentry) {
        const used = m.reentries?.get(p.uid) || 0;
        if (
          !m.roster.includes(p.uid) ||
          m.tables.some((t) => t.members.some((m) => m.uid === p.uid && m.point > 0)) ||
          p.reentryNumber !== used + 1 ||
          p.reentryNumber > Number(m.config.rebuyLimit || 0)
        )
          throw controlError(409, "复活凭证或次数无效");
      } else if (m.roster.includes(p.uid)) throw controlError(409, "玩家已经参加比赛");
      seen.add(p.uid);
    }
    const { game } = m.release;
    for (const p of admissions) {
      const used = new Set<number>(m.tables[0].members.map((p) => p.pos));
      const pos =
        Array.from({ length: game.config.maxPeople }, (_, i) => i).find((i) => !used.has(i)) ?? -1;
      m.tables[0].members.push({
        uid: p.uid,
        name: p.name,
        icon: p.icon,
        point: p.point,
        pos,
        state: 1,
        bot: false,
        lastOperation: 0,
        totalBet: 0,
        streetBet: 0,
        dealer: false,
        clubId: 0,
      });
      if (p.reentry) {
        m.reentries ||= new Map<number, number>();
        m.reentries.set(p.uid, p.reentryNumber!);
      } else m.roster.push(p.uid);
    }
    const live = m.tables.flatMap((t) => t.members).filter((p) => p.point > 0);
    for (const table of m.tables) {
      for (const p of table.members.filter((p) => p.point <= 0)) {
        ioOf(table).broadcast(PUSH.USER_STANDUP_ROOM, p.uid);
        const session = [...runtime.registry.sessions.values()].find(
          (s) => s.userId === p.uid && s.agentId === m.agentId,
        );
        if (session)
          game.watch(
            {
              ...table,
              members: table.members.filter((x) => x.uid !== p.uid),
            } as unknown as RoomState,
            session as unknown as PlayerSession,
          );
      }
      table.members = table.members.filter((p) => p.point > 0);
      const used = new Set<number>(table.members.filter((p) => p.pos >= 0).map((p) => p.pos));
      for (const p of table.members)
        if (p.pos < 0) {
          const free = Array.from({ length: game.config.maxPeople }, (_, i) => i).find(
            (i) => !used.has(i),
          );
          if (free != null) {
            p.pos = free;
            used.add(free);
          }
        }
    }
    if (live.length <= 1) {
      if (canWaitForReentry(m)) {
        m.waitingForReentry = true;
        for (const t of m.tables) {
          t.mtt.paused = true;
          ioOf(t).broadcast(20013);
        }
        m.revision++;
        return snapshot(m);
      }
      m.finished = true;
      for (const t of m.tables) {
        t.mtt.finished = true;
        ioOf(t).broadcast(20007, { mttId: m.id });
      }
      // Prize notifications are emitted only by an acknowledged award provider.
      m.revision++;
      return snapshot(m);
    }
    delete m.waitingForReentry;
    bindNextHand(m, selectGame());
    const count = Math.ceil(live.length / game.config.maxPeople);
    while (m.tables.length < count) allocateTable(m, m.tables.length);
    const targets = m.tables.slice(0, count);
    const min = Math.floor(live.length / count),
      max = Math.ceil(live.length / count);
    // Keep current seats whenever possible; move only overflow/closed-table players.
    const moving: { member: TournamentGameMember; from: TournamentGameTable }[] = [];
    for (const t of m.tables) {
      const limit = targets.includes(t) ? max : 0;
      while (t.members.length > limit) moving.push({ member: t.members.pop()!, from: t });
    }
    for (const target of targets) {
      while (target.members.length < min && moving.length) {
        const p = moving.shift();
        relocate(p!, target);
      }
    }
    while (moving.length) {
      const target = targets.slice().sort((a, b) => a.members.length - b.members.length)[0];
      relocate(moving.shift()!, target);
    }
    function relocate(
      { member, from }: { member: TournamentGameMember; from: TournamentGameTable },
      target: TournamentGameTable,
    ) {
      ioOf(from).broadcast(PUSH.USER_STANDUP_ROOM, member.uid);
      const used = new Set<number>(target.members.map((p) => p.pos));
      member.pos = Array.from({ length: game.config.maxPeople }, (_, i) => i).find(
        (p) => !used.has(p),
      )!;
      target.members.push(member);
      ioOf(from).sendUser(member.uid, 20004, { mttId: m.id, roomId: target.roomId });
      // Client reconnect/join chooses its new table from the authoritative room id.
    }
    for (const t of m.tables) {
      t.mtt.closed = !targets.includes(t);
      t.mtt.paused = t.mtt.closed;
      if (t.mtt.closed)
        ioOf(t).forEachPlayer((s) => {
          if (!live.some((p) => p.uid === s.userId))
            ioOf(t).send(s.ws, 20004, { mttId: m.id, roomId: targets[0].roomId });
        });
      if (!t.mtt.closed) {
        for (const p of t.members) {
          p.hole = [];
          p.folded = false;
          p.allIn = false;
          p.streetBet = 0;
          p.totalBet = 0;
          p.lastOperation = 0;
        }
        t.phase = "starting";
        t.startAt = Math.max(t.startAt, Date.now() + 500);
        t.mtt.reentries = m.reentries;
        for (const [ws, session] of runtime.registry.sessions)
          if (
            session.agentId === m.agentId &&
            session.inRoom !== false &&
            session.roomId === t.roomId
          ) {
            ioOf(t).send(
              ws,
              4199,
              Math.max(
                0,
                Number(m.config.rebuyLimit || 0) - (m.reentries?.get(session.userId) || 0),
              ),
            );
          }
        ioOf(t).broadcast(PUSH.ROOM_INFO, m.release.game.roomInfo(t as unknown as RoomState));
      }
    }
    m.revision++;
    return snapshot(m);
  }
  function setPause(m: TournamentGameMatch, p: TournamentGamePayload) {
    syncClock(m);
    if (m.finished || m.invalidated) throw controlError(409, "比赛已结束");
    if (
      typeof p.paused !== "boolean" ||
      !Number.isSafeInteger(p.pauseVersion) ||
      p.pauseVersion! < 1
    )
      throw controlError(400, "暂停指令无效");
    const version = m.pauseVersion || 0;
    if (p.pauseVersion! < version) return snapshot(m);
    if (p.pauseVersion === version) {
      if (Boolean(m.clock.pauseRequested) !== p.paused) throw controlError(409, "暂停指令版本冲突");
      return snapshot(m);
    }
    if (p.paused) {
      m.clock.pauseRequested = true;
      for (const table of m.tables) ioOf(table).broadcast(20013);
    } else {
      try {
        resumeTournamentClock(m.clock, now());
      } catch (error) {
        throw controlError(409, (error as TournamentGameError).message!);
      }
    }
    m.pauseVersion = p.pauseVersion;
    return snapshot(m);
  }
  function removeFinished(m: TournamentGameMatch) {
    if (
      !m.invalidated &&
      (!m.finished ||
        !m.awardsAcknowledged ||
        !reportsReady(m) ||
        m.tables.some((t) => t.hand || t.phase === "playing"))
    )
      throw controlError(409, "比赛尚有未完成牌局、回放或奖励通知");
    // Competition points are never cashed out. Keep the authenticated socket
    // alive and detach its room before discarding table-local references.
    for (const table of new Set<TournamentGameTable>([...m.tables, ...(m.retiredTables || [])])) {
      for (const [ws, session] of runtime.registry.sessions) {
        if (
          Number(session.agentId) !== m.agentId ||
          Number(session.roomId) !== table.roomId ||
          session.gameId !== table.gameId
        )
          continue;
        session.inRoom = false;
        if (session.roomLeave?.table === table) delete session.roomLeave;
        ioOf(table).send(ws, PUSH.ROOM_DISSMISS, { roomId: table.roomId });
      }
      table.members = [];
      table.observers = [];
      table.history = [];
      table.hand = null;
      table.fairCodes?.clear();
      table.playerPanelHands?.clear();
      table.playerPanelBots?.clear();
      table.roomFeatures?.players?.clear();
      delete table.roomFeatures;
      table.mtt.finalResults?.clear();
      table.retired = true;
      if (runtime.registry.getTable(table.roomId, table.agentId, table.gameId) === table)
        runtime.registry.removeTable(table.roomId, table.agentId, table.gameId);
    }
    m.tables = [];
    delete m.retiredTables;
    delete m.moves;
    m.finalResults?.clear();
    resident.matches.delete(keyOf(m.agentId, m.id));
    rememberClosed(m.agentId, m.id);
  }
  function cleanup(m: TournamentGameMatch) {
    if (!m.finished || !m.awardsAcknowledged) throw controlError(409, "比赛尚未确认最终奖励通知");
    m.cleanupAt ??= now() + cleanupDelay;
    if (now() < m.cleanupAt) return { released: false, cleanupAt: m.cleanupAt };
    if (
      !reportsReady(m) ||
      m.tables.some((t) => t.hand || t.phase === "playing") ||
      [...runtime.registry.sessions.values()].some(
        (s) =>
          s.leaveTask && s.roomLeave?.table?.mtt?.id === m.id && Number(s.agentId) === m.agentId,
      )
    )
      return { released: false, cleanupAt: m.cleanupAt };
    removeFinished(m);
    return { released: true };
  }
  function tick() {
    for (const [key, entry] of resident.tombstones!)
      if (entry.expiresAt <= now()) resident.tombstones!.delete(key);
    for (const m of [...resident.matches.values()]) {
      syncClock(m);
      if (m.cleanupAt != null && now() >= m.cleanupAt) cleanup(m);
    }
  }

  function distributedStart(p: TournamentGamePayload, release: TournamentGameRelease) {
    const key = keyOf(p.agentId, p.matchId),
      existing = resident.matches.get(key);
    if (existing) {
      if (!existing.config.distributed)
        throw controlError(409, "不能把旧单实例比赛转换为分布式比赛");
      if (p.controlVersion! < (existing.controlVersion || 0))
        throw controlError(409, "比赛控制请求已被新协调者取代");
      existing.controlVersion = p.controlVersion;
      return snapshot(existing);
    }
    const config = { ...p.config, levels: normalizeTournamentLevels(p.config?.levels) };
    if (
      !config.distributed ||
      !Number.isSafeInteger(config.initPoint) ||
      config.initPoint <= 0 ||
      !Number.isSafeInteger(config.startedAt)
    )
      throw controlError(400, "分布式比赛配置无效");
    if (
      !Array.isArray(p.roster) ||
      !p.roster.length ||
      p.roster.length > 5000 ||
      new Set<number>(p.roster).size !== p.roster.length ||
      p.roster.some((uid) => !Number.isSafeInteger(uid) || uid <= 0)
    )
      throw controlError(400, "比赛名单无效");
    const m = {
      id: p.matchId,
      agentId: p.agentId,
      controlVersion: p.controlVersion,
      release,
      config,
      roster: p.roster,
      reentries: new Map(),
      tables: [],
      revision: Number(p.revision) || 0,
      clock: p.clock || { delayMs: 0, completedRestIndex: -1 },
    };
    validateDistributedTables(m, p.tables);
    for (const row of p.tables) {
      const table = allocateTable(m, row.room_index - 1, row.room_id);
      table.members = row.players.map((player, pos) => ({
        ...player,
        pos,
        state: 1,
        bot: false,
        lastOperation: 0,
        totalBet: 0,
        streetBet: 0,
        dealer: false,
        clubId: 0,
      }));
      table.standby = false;
      release.game.queueStart(table as unknown as RoomState);
      table.mtt.paused = true;
    }
    resident.matches.set(key, m);
    return snapshot(m);
  }
  function validateDistributedTables(m: TournamentGameMatch, tables: TournamentGamePlacement[]) {
    if (!Array.isArray(tables) || tables.length > 5000) throw controlError(400, "分布式比赛桌无效");
    const ids = new Set(),
      players = new Set(),
      node = gameServerSlot(runtime.config || {});
    for (const table of tables) {
      if (
        !Number.isSafeInteger(table.room_id) ||
        table.room_id < 81000000 ||
        ids.has(table.room_id) ||
        !Array.isArray(table.players) ||
        table.players.length > 7
      )
        throw controlError(400, "比赛桌身份或人数无效");
      ids.add(table.room_id);
      for (const player of table.players) {
        if (
          !m.roster.includes(player.uid) ||
          players.has(player.uid) ||
          !Number.isSafeInteger(player.point) ||
          player.point <= 0
        )
          throw controlError(400, "比赛桌名单或积分无效");
        players.add(player.uid);
      }
      if (table.gameServerId !== node.id) throw controlError(403, "比赛桌不属于当前实例");
    }
  }
  function distributedCheckpoint(m: TournamentGameMatch, p: TournamentGamePayload) {
    if (!m.config.distributed) throw controlError(409, "比赛不是分布式模式");
    const target = p.checkpoint;
    if (!target || !Number.isSafeInteger(target.version) || typeof target.digest !== "string")
      throw controlError(400, "比赛协调检查点无效");
    if (m.revision === target.version) {
      if (m.committedDigest !== target.digest || (m.tables.length && target.gameRelease !== m.release.id))
        throw controlError(409, "比赛检查点摘要或玩法版本冲突");
      if (p.action === "distributed-release" && m.releasedRevision !== target.version)
        releaseDistributed(m, target);
      return snapshot(m);
    }
    if (target.version !== m.revision + 1 || !snapshot(m).checkpointReady)
      throw controlError(409, "比赛桌尚未全部完成当前手牌");
    const nextRoster = target.roster;
    if (
      !Array.isArray(nextRoster) ||
      new Set<number>(nextRoster).size !== nextRoster.length ||
      nextRoster.some((uid) => !Number.isSafeInteger(uid) || uid <= 0)
    )
      throw controlError(400, "下一检查点名单无效");
    const local = target.tables.filter(
      (table: TournamentGamePlacement) =>
        table.gameServerId === gameServerSlot(runtime.config || {}).id,
    );
    validateDistributedTables({ ...m, roster: nextRoster }, local);
    if (p.action === "distributed-prepare") {
      const release = local.length && !target.finished ? selectGame() : m.release;
      m.prepared = { digest: target.digest, release };
      return { processId: resident.processId, prepared: true, gameRelease: release.id };
    }
    const prepared = m.prepared;
    if (p.action !== "distributed-commit" || !prepared || prepared.digest !== target.digest ||
        (local.length && prepared.release.id !== target.gameRelease))
      throw controlError(409, "比赛检查点或玩法版本尚未准备");
    // prepare 后即使再次发布，commit 重试也必须使用同一个已确认的实例。
    bindNextHand(m, prepared.release);
    delete m.prepared;
    const previous = m.tables,
      oldMembers = new Map<number, TournamentGameMember>(
        previous.flatMap((table: TournamentGameTable) =>
          table.members.map((member) => [member.uid, member]),
        ),
      );
    m.moves = [];
    for (const table of previous)
      for (const member of table.members) {
        const destination = target.tables.find((row) =>
          row.players.some((player) => player.uid === member.uid),
        );
        if (destination && destination.room_id !== table.roomId)
          m.moves.push({ table, uid: member.uid, roomId: destination.room_id });
      }
    const retained: TournamentGameTable[] = [];
    m.roster = nextRoster;
    m.reentries = new Map<number, number>(
      Object.entries(target.reentries || {}).map(([uid, count]) => [Number(uid), count]),
    );
    for (const row of local) {
      let table = previous.find((table: TournamentGameTable) => table.roomId === row.room_id);
      if (!table) table = allocateTable(m, row.room_index - 1, row.room_id);
      table.members = row.players.map((player, pos) => ({
        ...oldMembers.get(player.uid),
        ...player,
        pos,
        state: 1,
        bot: false,
        hole: [],
        folded: false,
        allIn: false,
        streetBet: 0,
        totalBet: 0,
        lastOperation: 0,
      }));
      table.hand = null;
      table.phase = "starting";
      table.startAt = now() + 500;
      table.mtt.paused = true;
      table.mtt.finished = Boolean(target.finished);
      table.mtt.closed = false;
      table.mtt.reentries = m.reentries;
      retained.push(table);
    }
    m.retiredTables = previous.filter((table: TournamentGameTable) => !retained.includes(table));
    for (const table of m.retiredTables) {
      table.mtt.paused = true;
      table.mtt.closed = true;
    }
    m.tables = retained;
    m.revision = target.version;
    m.committedDigest = target.digest;
    m.finished = Boolean(target.finished);
    m.waitingForReentry = Boolean(target.waitingForReentry);
    return snapshot(m);
  }
  function releaseDistributed(m: TournamentGameMatch, target: TournamentGameCheckpoint) {
    if (m.releasedRevision === target.version) return;
    m.releasedRevision = target.version;
    for (const move of m.moves || [])
      ioOf(move.table).sendUser(move.uid, 20004, { mttId: m.id, roomId: move.roomId });
    for (const table of m.retiredTables || []) {
      for (const [ws, session] of runtime.registry.sessions)
        if (session.agentId === m.agentId && session.roomId === table.roomId) {
          if (!(m.moves || []).some((move) => move.uid === session.userId))
            ioOf(table).send(ws, 20004, { mttId: m.id, roomId: target.tables[0]?.room_id });
          session.inRoom = false;
        }
      runtime.registry.removeTable(table.roomId, m.agentId, table.gameId);
    }
    delete m.moves;
    delete m.retiredTables;
    for (const table of m.tables) {
      table.mtt.paused = Boolean(m.finished || m.waitingForReentry);
      table.startAt = Math.max(table.startAt, now() + 500);
      if (m.finished) ioOf(table).broadcast(20007, { mttId: m.id });
      else
        ioOf(table).broadcast(PUSH.ROOM_INFO, m.release.game.roomInfo(table as unknown as RoomState));
    }
  }
  async function handle(ws: TournamentGameSocket, body: unknown) {
    try {
      const p = verifyControl<TournamentGamePayload>(secret, body);
      if (
        !Number.isSafeInteger(p.agentId) ||
        p.agentId <= 0 ||
        !Number.isSafeInteger(p.matchId) ||
        p.matchId <= 0
      )
        throw controlError(400, "比赛身份无效");
      if (
        (runtime.config?.game_servers?.length as number) > 1 &&
        !runtime.config!.game_server_directory
      ) {
        const owner = selectGameServer(runtime.config!, `tournament:${p.agentId}:${p.matchId}`);
        if (owner.id !== gameServerSlot(runtime.config).id)
          throw controlError(409, "比赛不属于此游戏服");
      }
      const data =
        p.action.startsWith("distributed-") ||
        ["status", "cleanup", "invalidate", "pause"].includes(p.action)
          ? await dispatch(p)
          : await dedup.run("control:" + tournamentRequestKey(p), () => dispatch(p));
      if (ws.readyState === 1) ws.send(JSON.stringify({ code: 200, data }));
    } catch (error) {
      if (ws.readyState === 1)
        ws.send(
          JSON.stringify({
            code: (error as TournamentGameError).status || 503,
            error: (error as TournamentGameError).message!,
            reason: (error as TournamentGameError).reason,
          }),
        );
    }
  }
  async function dispatch(p: TournamentGamePayload) {
    let data: unknown;
    const current = resident.matches.get(keyOf(p.agentId, p.matchId));
    if (current?.config.distributed || p.action.startsWith("distributed-")) {
      if (!Number.isSafeInteger(p.controlVersion) || p.controlVersion! <= 0)
        throw controlError(409, "分布式比赛控制序号缺失");
      if (current && p.controlVersion! < (current.controlVersion || 0))
        throw controlError(409, "比赛控制请求已被新协调者取代");
      if (current) current.controlVersion = p.controlVersion;
    }
    if (p.action === "distributed-start" || p.action === "start") {
      assertNotClosed(p);
      if (p.action === "distributed-start" && runtime.gameServerDraining && p.tables?.length)
        throw controlError(409, "实例排空，不接收新比赛桌");
      if (runtime.env === "prod") {
        const row = await runtime.rpc?.lobby?.getMatch(p.matchId);
        if (!row || Number(row.agent_id) !== p.agentId || ![1, 2].includes(Number(row.state)))
          throw controlError(409, "比赛不允许创建牌桌");
      }
      assertNotClosed(p);
      const existing = resident.matches.get(keyOf(p.agentId, p.matchId));
      const distributed = p.action === "distributed-start";
      const release = existing?.release ?? selectGame();
      if (distributed && p.gameRelease !== undefined && p.gameRelease !== release.id)
        throw controlError(409, "比赛游戏版本与分桌计划冲突");
      return distributed ? distributedStart(p, release) : start(p, release);
    } else if (p.action === "payment") {
      if (!payment) throw controlError(403, "本地比赛钱包不适用于生产");
      data = await payment(p);
    } else {
      const m = resident.matches.get(keyOf(p.agentId, p.matchId));
      if (!m && p.action === "invalidate") {
        rememberClosed(p.agentId, p.matchId);
        return { invalidated: true, released: true };
      }
      if (!m && p.action === "distributed-detach") return { released: true };
      if (!m && p.action === "cleanup") return { released: true };
      if (!m)
        throw Object.assign(controlError(404, "比赛牌桌不存在"), { reason: "MATCH_STATE_LOST" });
      if (p.action === "distributed-initial-release") {
        if (!m.config.distributed) throw controlError(409, "比赛不是分布式模式");
        if (!m.initialReleased) {
          m.initialReleased = true;
          for (const table of m.tables) {
            table.mtt.paused = false;
            table.startAt = now() + 500;
          }
        }
        return snapshot(m);
      }
      if (p.action === "distributed-detach") {
        if (!m.config.distributed || m.tables.length) throw controlError(409, "比赛实例仍有活动桌");
        resident.matches.delete(keyOf(m.agentId, m.id));
        return { released: true };
      }
      if (p.action === "distributed-clock") {
        if (!m.config.distributed) throw controlError(409, "比赛不是分布式模式");
        m.clock = { ...p.clock };
        m.pauseVersion = p.pauseVersion;
        for (const table of m.tables) table.mtt.clock = m.clock;
        return { processId: resident.processId, synced: true };
      }
      if (p.action.startsWith("distributed-")) return distributedCheckpoint(m, p);
      if (p.action === "invalidate") {
        if (m.awardsAcknowledged) throw controlError(409, "已确认最终奖励的比赛不可按异常在局作废");
        m.invalidated = true;
        removeFinished(m);
        return { invalidated: true, released: true };
      }
      if (p.action === "pause") data = setPause(m, p);
      else if (p.action === "advance") data = advance(m, p);
      else if (p.action === "awards") {
        if (!m.finished) throw controlError(409, "比赛尚未结束");
        try {
          validateTournamentFinalRanks(p.results);
        } catch (error) {
          throw controlError(400, (error as TournamentGameError).message!);
        }
        if (
          !Array.isArray(p.results) ||
          p.results.length !== m.roster.length ||
          new Set<number>(p.results.map((item) => item.uid)).size !== m.roster.length ||
          p.results.some(
            (item) =>
              !m.roster.includes(item.uid) ||
              !Number.isSafeInteger(item.rank) ||
              item.rank < 1 ||
              item.rank > m.roster.length ||
              ![item.award, item.ticketNum].every((n) => Number.isSafeInteger(n) && n >= 0),
          )
        )
          throw controlError(400, "最终奖励通知名单或金额无效");
        const digest = JSON.stringify(p.results);
        if (m.awardsAcknowledged) {
          if (m.awardsDigest !== digest) throw controlError(409, "最终奖励通知与原记录冲突");
          return { acknowledged: true };
        }
        m.finalResults = new Map();
        for (const item of p.results || []) {
          if (!m.roster.includes(item.uid)) throw controlError(400, "奖励玩家不在本场名单");
          const table =
            m.tables.find((t) => t.members.some((x) => x.uid === item.uid)) || m.tables[0];
          // Send directly to authenticated participants, including players already eliminated/moved.
          const result = {
            mttId: m.id,
            ...item,
            bounty: 0,
            isFinal: true,
            isDisuse: item.rank !== 1,
          };
          m.finalResults.set(item.uid, result);
          for (const [ws, session] of runtime.registry.sessions)
            if (
              session.agentId === m.agentId &&
              session.userId === item.uid &&
              session.inRoom !== false &&
              m.tables.some((t) => t.roomId === session.roomId)
            )
              ioOf(table).send(ws, 20010, result);
        }
        for (const table of m.tables) table.mtt.finalResults = m.finalResults;
        m.awardsDigest = digest;
        m.awardsAcknowledged = true;
        data = { acknowledged: true };
      } else if (p.action === "cleanup") data = cleanup(m);
      else if (p.action === "status") data = snapshot(m);
      else throw controlError(400, "未知比赛调度操作");
    }
    return data;
  }
  return { handle, snapshot, tick };
}
