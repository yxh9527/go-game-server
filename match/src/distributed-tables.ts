import type {
  GameRuntime,
  RoomState,
  GameServerNode,
  RedisCommands,
  ServiceConfig,
} from "../../shared/types";
import { randomUUID, createHash } from "node:crypto";
import {
  discoverGameServers,
  createGameServerDirectory,
  publicGameServerDomain,
} from "../../shared/game-server-routing";
import {
  normalizeTournamentLevels,
  updateTournamentClock,
  blindAt,
  resumeTournamentClock,
} from "../../shared/tournament-blinds";
import { lateRegistrationOpen } from "../../shared/tournament-registration";
import type {
  DistributedAdmission,
  DistributedCheckpoint,
  DistributedClock,
  DistributedMatchConfig,
  DistributedNodeState,
  DistributedPendingCheckpoint,
  DistributedPlacement,
  DistributedPlacementList,
  DistributedPlayer,
  DistributedRemotePlayer,
  DistributedRemoteSnapshot,
  DistributedRemoteTable,
  DistributedTournamentOptions,
  DistributedTournamentPlan,
  DistributedTournamentTablesService,
  TournamentBlindLevel,
  TournamentTableRow,
} from "./types";

const failure = (message: string, status = 503, reason?: unknown) =>
  Object.assign(new Error(message), { status, reason });
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Match owns the global checkpoint/clock. Game nodes only run their assigned
// physical tables and wait at hand boundaries until this coordinator releases.
export function createDistributedTournamentTables(
  runtime: GameRuntime & { config: ServiceConfig },
  { requestControl, blindPlan }: DistributedTournamentOptions,
) {
  const redis = (runtime.bus?.redis || runtime.rpc?.bus?.redis) as RedisCommands &
    Required<Pick<RedisCommands, "get" | "set" | "eval">>;
  if (!redis?.get || !redis?.set || !redis?.eval)
    throw new Error("Distributed tournaments require Redis");
  const secret = runtime.config.match_control_secret;
  const now = () => runtime.clock?.() ?? Date.now();
  const keyOf = (row: TournamentTableRow) =>
    `gogame:tournament-plan:v2:${Number(row.agent_id)}:${Number(row.id)}`;
  async function locked<T>(
    row: TournamentTableRow,
    work: (
      plan: DistributedTournamentPlan | null,
      save: (plan: DistributedTournamentPlan) => Promise<void>,
      controlVersion: number,
    ) => T | PromiseLike<T>,
  ): Promise<T> {
    const key = keyOf(row),
      lock = key + ":lock",
      token = randomUUID(),
      until = Date.now() + 15000;
    while ((await redis.set!(lock, token, "PX", 30000, "NX")) !== "OK") {
      if (Date.now() >= until) throw failure("比赛分桌协调繁忙");
      await delay(25);
    }
    let valid = true,
      renewing = false;
    const timer = setInterval(async () => {
      if (renewing) return;
      renewing = true;
      try {
        valid =
          Number(
            await redis.eval!(
              "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('PEXPIRE',KEYS[1],ARGV[2]) else return 0 end",
              1,
              lock,
              token,
              30000,
            ),
          ) === 1;
      } catch {
        valid = false;
      } finally {
        renewing = false;
      }
    }, 8000);
    timer.unref();
    const save = async (plan: DistributedTournamentPlan) => {
      if (!valid) throw failure("比赛分桌协调锁已丢失");
      const ttl = plan.releasedAt ? Math.max(1, plan.releasedAt + 3600000 - Date.now()) : 0;
      const result: unknown = await redis.eval!(
        "if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end if tonumber(ARGV[3])>0 then redis.call('SET',KEYS[2],ARGV[2],'PX',ARGV[3]) else redis.call('SET',KEYS[2],ARGV[2]) end return 1",
        2,
        lock,
        key,
        token,
        JSON.stringify(plan),
        ttl,
      );
      if (Number(result) !== 1) throw failure("比赛分桌协调锁已丢失");
    };
    try {
      const controlVersion = Number(await redis.incr!("gogame:tournament-control-sequence:v2"));
      if (!Number.isSafeInteger(controlVersion) || controlVersion <= 0)
        throw failure("比赛控制序号无效");
      const plan = JSON.parse(
        (await redis.get!(key)) || "null",
      ) as DistributedTournamentPlan | null;
      if (plan) plan.controlVersion = controlVersion;
      return await work(plan, save, controlVersion);
    } finally {
      clearInterval(timer);
      await redis.eval!(
        "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end",
        1,
        lock,
        token,
      );
    }
  }
  async function nodeOf(id: string): Promise<GameServerNode> {
    const node = await createGameServerDirectory(redis, runtime.config).get(id);
    if (!node?.online) throw failure("比赛游戏服实例不可用", 503);
    return node;
  }
  async function call(
    plan: DistributedTournamentPlan,
    id: string,
    action: string,
    body: Record<string, unknown> = {},
  ): Promise<DistributedRemoteSnapshot> {
    const node = await nodeOf(id);
    // 迁入节点先创建无牌局的空壳，下一手版本由参与本轮的节点共同确认。
    const initial = action === "distributed-start" && plan.phase === "starting";
    const result = await requestControl<DistributedRemoteSnapshot>(node.address, secret as string, {
      agentId: plan.agentId,
      matchId: plan.matchId,
      controlVersion: plan.controlVersion,
      action,
      ...(initial && plan.gameRelease ? { gameRelease: plan.gameRelease } : {}),
      ...body,
    });
    const expected = plan.nodes[id]?.processId;
    if (expected && result.processId && expected !== result.processId)
      throw failure("比赛实例进程已更换", 404, "MATCH_STATE_LOST");
    if (initial) {
      const release = result.gameRelease;
      if (typeof release !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(release) ||
          (plan.gameRelease !== undefined && plan.gameRelease !== release))
        throw failure("比赛实例未确认原玩法版本", 503, "MATCH_INTEGRITY_FAILURE");
      plan.gameRelease = release;
    }
    if (result.processId)
      plan.nodes[id] = { ...(plan.nodes[id] || {}), processId: result.processId };
    return result;
  }
  async function placements(
    players: DistributedPlayer[],
    nodes: readonly GameServerNode[],
    previous: DistributedPlacement[] = [],
  ): Promise<DistributedPlacement[]> {
    const size = Math.ceil(players.length / 7),
      groups: DistributedPlayer[][] = Array.from({ length: Math.max(1, size) }, () => []);
    players.forEach((player, index) => groups[index % groups.length].push({ ...player }));
    const result: DistributedPlacement[] = [];
    for (let index = 0; index < groups.length; index++) {
      const existing = previous[index],
        same = existing && nodes.find((node) => node.id === existing.gameServerId);
      const node = same || nodes[index % nodes.length];
      const roomId = same
        ? existing.room_id
        : 81000000 + Number(await redis.incr!("gogame:tournament-room-sequence:v2"));
      result.push({
        room_id: roomId,
        room_index: index + 1,
        gameServerId: node.id,
        public_ws_url: node.public_ws_url,
        domain: publicGameServerDomain(node),
        players: groups[index],
      });
    }
    return result;
  }
  function output(plan: DistributedTournamentPlan, snapshots: DistributedRemoteSnapshot[] = []) {
    const players: DistributedRemotePlayer[] = plan.tables.flatMap((table: DistributedPlacement) =>
      table.players.map((player) => ({
        uid: player.uid,
        point: player.point,
        roomId: table.room_id,
      })),
    );
    const blind = blindAt(plan.config, now(), plan.clock);
    return {
      distributed: true,
      gameServerId: "distributed",
      processId: plan.processId,
      revision: plan.revision,
      tables: plan.tables.map((table: DistributedPlacement) => ({
        ...table,
        players: table.players.map((player) => player.uid),
        player_nums: table.players.length,
      })),
      players,
      finished: Boolean(plan.finished),
      waitingForReentry: Boolean(plan.waitingForReentry),
      clock: {
        ...blind,
        restUntil: plan.clock.restUntil || 0,
        pauseRequested: Boolean(plan.clock.pauseRequested),
        pauseAt: plan.clock.pauseAt ?? null,
        pauseVersion: plan.pauseVersion || 0,
        registrationDelayMs: plan.clock.registrationDelayMs || 0,
        waitingForRest: plan.clock.waitingIndex != null && !plan.clock.restUntil,
        autoPauseIndex: plan.clock.autoPauseIndex ?? null,
        completedPauseIndex: plan.clock.completedPauseIndex ?? -1,
      },
      ready:
        !plan.clock.pauseRequested &&
        plan.clock.waitingIndex == null &&
        snapshots.length > 0 &&
        snapshots.every((snapshot) => snapshot.checkpointReady),
    };
  }
  async function sync(plan: DistributedTournamentPlan, snapshots: DistributedRemoteSnapshot[]) {
    const previousAutoPause = plan.clock.autoPauseIndex;
    const remote = snapshots.flatMap((snapshot) => snapshot.tableStates || []);
    const model = {
      config: plan.config,
      clock: plan.clock,
      finished: plan.finished,
      tables: remote.map((table: DistributedRemoteTable) => ({
        hand: table.handActive ? {} : null,
        phase: table.phase,
        startAt: table.startAt,
        mtt: { closed: table.closed, paused: true },
      })),
    };
    updateTournamentClock(model, now());
    if (plan.clock.autoPauseIndex != null && plan.clock.autoPauseIndex !== previousAutoPause)
      plan.pauseVersion = (plan.pauseVersion || 0) + 1;
    await Promise.all(
      Object.keys(plan.nodes).map((id) =>
        call(plan, id, "distributed-clock", {
          clock: plan.clock,
          pauseVersion: plan.pauseVersion || 0,
        }),
      ),
    );
  }
  async function start(
    row: TournamentTableRow,
    players: { userId: number; name: string; avatar?: unknown; points: number }[],
    frozenLevels?: unknown[],
  ) {
    return locked(row, async (plan, save, controlVersion) => {
      const roster: DistributedPlayer[] = players.map((player) => ({
        uid: player.userId,
        name: player.name,
        icon: player.avatar,
        point: player.points,
      }));
      if (plan && plan.rosterDigest !== digest(roster))
        throw failure("原比赛报名名单与分桌计划冲突", 409);
      if (!plan) {
        const nodes = await discoverGameServers(runtime, { includeDraining: false });
        if (!nodes.length) throw failure("没有可用的比赛实例");
        const levels = normalizeTournamentLevels(frozenLevels || (await blindPlan(row)));
        plan = {
          agentId: Number(row.agent_id),
          matchId: Number(row.id),
          controlVersion,
          processId: randomUUID(),
          rosterDigest: digest(roster),
          roster: roster.map((player) => player.uid),
          config: {
            initPoint: Number(row.init_point),
            forceShowCard: Number(row.force_show_card) !== 0,
            currency: row.currency || "CNY",
            name: row.championship_name || "[]",
            levels,
            startedAt: Number(row.start_time),
            rebuyLimit: Number(row.rebuy_time || 0),
            lateLevel: Number(row.delay_register_level || 0),
            lateSeconds: Number(row.delay_register_time || 0),
            distributed: true,
          },
          tables: await placements(roster, nodes),
          clock: { delayMs: 0, completedRestIndex: -1 },
          revision: 0,
          nodes: {},
          reentries: {},
          phase: "starting",
        };
        for (const table of plan.tables) plan.nodes[table.gameServerId] = {};
        await save(plan); // Pin placement before any remote side effect.
      }
      if (plan.phase === "starting") {
        for (const id of Object.keys(plan.nodes)) {
          await call(plan, id, "distributed-start", {
            config: plan.config,
            roster: plan.roster,
            clock: plan.clock,
            tables: plan.tables.filter((table: RoomState) => table.gameServerId === id),
          });
          await save(plan);
        }
        plan.phase = "running";
        plan.initialRelease = true;
        await save(plan);
      }
      const result = output(plan);
      Object.defineProperties(result.tables, {
        processId: { value: plan.processId },
        gameServerId: { value: "distributed" },
      });
      return result.tables as unknown as DistributedPlacementList;
    });
  }
  async function status(row: TournamentTableRow) {
    return locked(row, async (plan, save) => {
      if (!plan) throw failure("比赛分桌计划丢失", 404, "MATCH_STATE_LOST");
      if (plan.pending || plan.initialRelease) return output(plan); // Never advance past an unacknowledged checkpoint.
      const snapshots = await Promise.all(
        Object.keys(plan.nodes).map((id) => call(plan, id, "status")),
      );
      const players = snapshots.flatMap((snapshot) => snapshot.players);
      if (new Set<number>(players.map((player) => player.uid)).size !== players.length)
        throw failure("跨实例比赛玩家重复", 503, "MATCH_INTEGRITY_FAILURE");
      await sync(plan, snapshots);
      const result = output(plan, snapshots);
      result.players = players;
      await save(plan);
      return result;
    });
  }
  async function advance(row: TournamentTableRow, checkpoint: DistributedCheckpoint) {
    return locked(row, async (plan, save) => {
      if (!plan) throw failure("比赛计划丢失", 404, "MATCH_STATE_LOST");
      if (plan.revision > checkpoint.revision) return output(plan);
      if (plan.revision !== checkpoint.revision) throw failure("比赛检查点版本冲突", 409);
      if (!plan.pending) {
        const snapshots = await Promise.all(
          Object.keys(plan.nodes).map((id) => call(plan, id, "status")),
        );
        if (snapshots.some((snapshot) => !snapshot.checkpointReady))
          throw failure("仍有比赛桌在进行当前手牌", 409);
        const players: DistributedPlayer[] = snapshots
          .flatMap((snapshot) => snapshot.players)
          .filter((player) => player.point > 0)
          .map((player) => {
            const previous = plan.tables
              .flatMap((table: DistributedPlacement) => table.players)
              .find((item) => item.uid === player.uid);
            return { ...previous, ...player };
          });
        for (const admission of checkpoint.admissions || []) {
          if (players.some((player) => player.uid === admission.uid))
            throw failure("晚报名玩家重复", 409);
          players.push({
            uid: admission.uid,
            name: admission.name,
            icon: admission.icon,
            point: admission.point,
          });
          if (admission.reentry) plan.reentries[admission.uid] = admission.reentryNumber as number;
          else if (!plan.roster.includes(admission.uid)) plan.roster.push(admission.uid);
        }
        const active = await discoverGameServers(runtime, { includeDraining: false });
        if (!active.length) throw failure("没有接收比赛桌的实例");
        const waiting =
          players.length <= 1 &&
          plan.config.rebuyLimit > 0 &&
          lateRegistrationOpen(
            {
              state: 2,
              start_time: plan.config.startedAt,
              delay_register_level: plan.config.lateLevel,
              delay_register_time: plan.config.lateSeconds,
            },
            { ...plan.clock, ...blindAt(plan.config, now(), plan.clock) },
            now(),
          ) &&
          plan.roster.some(
            (uid) =>
              !players.some((player) => player.uid === uid) &&
              (plan.reentries[uid] || 0) < plan.config.rebuyLimit,
          );
        const tables = await placements(players, active, plan.tables);
        plan.pending = {
          version: plan.revision + 1,
          tables,
          finished: players.length <= 1 && !waiting,
          waitingForReentry: waiting,
          digest: digest({ tables, revision: plan.revision + 1 }),
          roster: plan.roster,
          reentries: plan.reentries,
        };
        await save(plan);
      }
      const target = plan.pending!;
      // New members receive an empty paused match shell before prepare.
      for (const id of new Set<string>(
        target.tables.map((table: DistributedPlacement) => table.gameServerId),
      )) {
        if (plan.nodes[id]?.processId) continue;
        if (!plan.nodes[id]) {
          plan.nodes[id] = {};
          await save(plan);
        }
        await call(plan, id, "distributed-start", {
          config: plan.config,
          roster: plan.roster,
          clock: plan.clock,
          tables: [],
          revision: plan.revision,
        });
        await save(plan);
      }
      if (!target.gameRelease) {
        let selected: string | undefined;
        const owners = new Set(target.tables.map(table => table.gameServerId));
        for (const id of Object.keys(plan.nodes)) {
          const reply = await call(plan, id, "distributed-prepare", { checkpoint: target, clock: plan.clock });
          if (!owners.has(id)) continue;
          const version = reply.gameRelease;
          if (!version || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(version) || (selected && version !== selected))
            throw failure("比赛桌下一手玩法版本尚未一致", 409);
          selected = version;
        }
        // 提交前持久化；即使响应丢失也不重新选择下一手版本。
        target.gameRelease = selected ?? plan.gameRelease;
        await save(plan);
      }
      for (const id of Object.keys(plan.nodes)) {
        await call(plan, id, "distributed-commit", { checkpoint: target, clock: plan.clock });
      }
      plan.gameRelease = target.gameRelease;
      plan.tables = target.tables;
      plan.revision = target.version;
      plan.finished = target.finished;
      plan.waitingForReentry = target.waitingForReentry;
      plan.releasePending = target;
      delete plan.pending;
      await save(plan);
      return output(plan);
    });
  }
  async function release(row: TournamentTableRow) {
    return locked(row, async (plan, save) => {
      if (plan?.initialRelease) {
        for (const id of Object.keys(plan.nodes))
          await call(plan, id, "distributed-initial-release");
        delete plan.initialRelease;
        await save(plan);
      }
      if (!plan?.releasePending) return;
      for (const id of Object.keys(plan.nodes))
        await call(plan, id, "distributed-release", {
          checkpoint: plan.releasePending,
          clock: plan.clock,
        });
      const participating = new Set<string>(
        plan.tables.map((table: DistributedPlacement) => table.gameServerId),
      );
      for (const id of Object.keys(plan.nodes))
        if (!participating.has(id)) {
          await call(plan, id, "distributed-detach");
          delete plan.nodes[id];
        }
      delete plan.releasePending;
      await save(plan);
    });
  }
  async function pause(
    row: TournamentTableRow,
    command: { paused: boolean; pauseVersion: number },
  ) {
    return locked(row, async (plan, save) => {
      if (!plan) throw failure("比赛计划丢失", 404, "MATCH_STATE_LOST");
      if (command.pauseVersion > (plan.pauseVersion || 0)) {
        if (command.paused) plan.clock.pauseRequested = true;
        else resumeTournamentClock(plan.clock, now());
        plan.pauseVersion = command.pauseVersion;
      }
      const snapshots = await Promise.all(
        Object.keys(plan.nodes).map((id) => call(plan, id, "status")),
      );
      await sync(plan, snapshots);
      await save(plan);
      return output(plan, snapshots);
    });
  }
  async function broadcast(
    row: TournamentTableRow,
    action: "awards" | "cleanup" | "invalidate",
    body: Record<string, unknown>,
  ) {
    return locked(row, async (plan, save) => {
      if (!plan) {
        if (["cleanup", "invalidate"].includes(action))
          return { released: true, invalidated: true };
        throw failure("比赛计划丢失", 404, "MATCH_STATE_LOST");
      }
      const results = await Promise.all(
        Object.keys(plan.nodes).map(async (id) => {
          try {
            return await call(plan, id, action, body);
          } catch (error) {
            if (
              action === "invalidate" &&
              !(await createGameServerDirectory(redis, runtime.config).get(id))?.online
            )
              return { invalidated: true, released: true };
            throw error;
          }
        }),
      );
      if (
        action === "invalidate" ||
        (action === "cleanup" && results.every((result) => result.released))
      )
        plan.releasedAt ??= Date.now();
      await save(plan);
      return {
        released: results.every((result) => result.released),
        invalidated: action === "invalidate",
        acknowledged: action === "awards",
      };
    });
  }
  return {
    start,
    status,
    advance,
    release,
    pause,
    awards: (row: TournamentTableRow, results: unknown[]) =>
      broadcast(row, "awards", { results, deliveryVersion: 2 }),
    cleanup: (row: TournamentTableRow) => broadcast(row, "cleanup", {}),
    invalidate: (row: TournamentTableRow) => broadcast(row, "invalidate", {}),
  } satisfies DistributedTournamentTablesService;
}
