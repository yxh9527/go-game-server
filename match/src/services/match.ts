import type { GameRuntime } from "../../../shared/types";
import { createHash } from "node:crypto";
import type {
  MatchInput,
  MatchPreparedTemplate,
  MatchNumberField,
  MatchTemplateRuntime,
} from "../types";

const MATCH_COLUMNS = [
  "agent_id",
  "championship_name",
  "consults",
  "game_type",
  "room_type",
  "championship_type",
  "register_type",
  "register_gold",
  "service_gold",
  "refund_service_fee",
  "currency",
  "register_ticket",
  "ticket_id",
  "allow_ticket_pay",
  "ticket_value",
  "ticket_name",
  "init_point",
  "min_player",
  "max_player",
  "delay_register_level",
  "delay_register_time",
  "register_time_limit",
  "rest_time",
  "rest_time_interval",
  "increase_bind_time",
  "rebuy_time",
  "max_buy",
  "force_show_card",
  "fix_pot",
  "total_pot",
  "free_type_pot",
  "bonus_pot",
  "bounty_pot",
  "blinds_id",
  "blind_type",
  "award_id",
  "award_json",
  "state",
  "start_time",
  "end_time",
  "sort_index",
  "current_player",
  "current_live_player",
  "blind_level",
  "big_blind",
  "small_blind",
  "settlement_type",
  "domain",
  "shield",
  "create_time",
  "update_time",
] as const;

function pick(row: MatchInput): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of MATCH_COLUMNS) {
    if (row[key] !== undefined) {
      out[key] = row[key];
    }
  }
  return out;
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function stableConfig(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableConfig);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stableConfig(item)]),
    );
  return value;
}

export async function createMatchService(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as MatchTemplateRuntime;
  const constants = await import("../constants");
  const { newEnvelope } = await import("../envelope");
  const { validateAwardJSON } = await import("../award");
  const { AppError } = await import("../errors");
  const store = runtime.store;

  async function publish(event: string, payload: unknown): Promise<void> {
    await runtime.bus.publish(constants.REDIS_CHANNEL_MATCH, newEnvelope(event, payload));
  }

  async function fillAward(row: Record<string, unknown>): Promise<void> {
    if (row.award_json || !row.award_id) {
      return;
    }
    const award = await store.getAward(row.award_id);
    if (!award) {
      throw new AppError(404, "award template not found");
    }
    row.award_json = award.detail;
  }

  async function get(id: unknown) {
    const row = await store.getMatch(id);
    if (!row) {
      throw new AppError(404, "not found");
    }
    return row;
  }

  async function prepare(body: MatchInput): Promise<MatchPreparedTemplate> {
    const row = pick(body);
    row.currency = row.currency || constants.DEFAULT_CURRENCY;
    row.game_type = row.game_type || constants.TEXAS_GAME_TYPE;
    row.room_type = row.room_type || constants.TEXAS_MATCH_ROOM;
    row.force_show_card = row.force_show_card ?? 1;
    row.refund_service_fee = 1; // Refund both entry and service fees.
    row.agent_id = Number(row.agent_id || (runtime.env === "dev" ? 1 : 0));
    if (!Number.isSafeInteger(row.agent_id) || (row.agent_id as number) <= 0)
      throw new AppError(400, "agent_id is required");
    if (row.start_time !== undefined) {
      row.start_time = Number(row.start_time);
      if (!Number.isSafeInteger(row.start_time) || (row.start_time as number) < 1000000000000)
        throw new AppError(400, "start_time must be epoch milliseconds");
    }
    for (const key of [
      "register_gold",
      "service_gold",
      "register_ticket",
      "init_point",
      "min_player",
      "max_player",
      "delay_register_level",
      "delay_register_time",
      "rebuy_time",
    ] satisfies MatchNumberField[]) {
      const value = Number(row[key] ?? (key === "min_player" ? 2 : 0));
      if (!Number.isSafeInteger(value) || value < 0)
        throw new AppError(400, key + " must be a nonnegative integer");
      row[key] = value;
    }
    if (
      (row.min_player as number) < 2 ||
      ((row.max_player as number) > 0 && (row.max_player as number) < (row.min_player as number))
    )
      throw new AppError(400, "invalid player limits");
    if ((row.register_ticket as number) > 1000)
      throw new AppError(400, "registration ticket count exceeds transaction limit");
    if (
      (row.register_ticket as number) > 0 &&
      (!Number.isSafeInteger(Number(row.ticket_id)) || Number(row.ticket_id) <= 0)
    )
      throw new AppError(400, "ticket_id is required for ticket registration");
    if ((row.max_player as number) > 5000 || (row.min_player as number) > 5000)
      throw new AppError(400, "current tournament capacity is 5000 players");
    if ((row.init_point as number) <= 0) throw new AppError(400, "init_point is required");
    if (!Number.isSafeInteger((row.init_point as number) * ((row.max_player as number) || 5000)))
      throw new AppError(400, "total tournament chips exceed safe integer range");
    if (
      (row.rebuy_time as number) > 100 ||
      !Number.isSafeInteger(
        (row.init_point as number) *
          ((row.max_player as number) || 5000) *
          (1 + (row.rebuy_time as number)),
      )
    )
      throw new AppError(400, "tournament rebuy count or total chips exceed transaction limits");
    if (Number(row.game_type) !== 19 || Number(row.room_type) !== 101)
      throw new AppError(400, "only Holdem tournaments are supported");
    await fillAward(row);
    try {
      validateAwardJSON(row.award_json);
    } catch (error) {
      throw new AppError(400, (error as { message: string }).message);
    }
    if (row.award_json && typeof row.award_json !== "string")
      row.award_json = JSON.stringify(row.award_json);
    return row as MatchPreparedTemplate;
  }

  return {
    prepare,
    async publishAll(
      body: MatchInput,
      requestId: unknown,
      rawAgents: unknown,
      snapshot?: (id: number) => Promise<unknown>,
    ) {
      if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(requestId))
        throw new AppError(400, "无效的批量发布编号");
      if (!Array.isArray(rawAgents) || rawAgents.some((id) => !Number.isSafeInteger(id) || id <= 0))
        throw new AppError(400, "代理列表无效");
      if (!store.publishMatches) throw new AppError(503, "请先更新 data-center 的比赛批量发布接口");
      const input = pick(body);
      for (const key of [
        "agent_id",
        "state",
        "create_time",
        "update_time",
        "current_player",
        "current_live_player",
        "end_time",
      ])
        delete input[key];
      const configHash = createHash("sha256")
        .update(JSON.stringify(stableConfig(input)))
        .digest("hex");
      const row = await prepare({ ...input, agent_id: 1, state: 1 });
      if (!row.start_time) throw new AppError(400, "请设置开赛时间");
      row.current_player = 0;
      row.current_live_player = 0;
      row.create_time = row.update_time = nowSec();
      const rows = await store.publishMatches({
        requestId,
        configHash,
        agents: [...new Set(rawAgents as number[])],
        row,
      });
      const results = [];
      for (const created of rows) {
        try {
          await publish(
            snapshot ? "match_snapshot" : constants.EVENT_MATCH_UPSERT,
            snapshot ? await snapshot(created.id) : created,
          );
          results.push({
            agentId: Number(created.agent_id),
            matchId: created.id,
            status: "created",
            synchronized: true,
          });
        } catch {
          // Creation is durable. Retrying this publication only republishes existing rows.
          results.push({
            agentId: Number(created.agent_id),
            matchId: created.id,
            status: "created",
            synchronized: false,
          });
        }
      }
      return { requestId, total: results.length, results };
    },
    async list() {
      return store.listMatches();
    },
    get,
    async create(body: MatchInput) {
      const row = await prepare(body);
      row.currency = row.currency || constants.DEFAULT_CURRENCY;
      row.game_type = row.game_type || constants.TEXAS_GAME_TYPE;
      row.room_type = row.room_type || constants.TEXAS_MATCH_ROOM;
      row.state = row.state ?? constants.MATCH_STATE_DRAFT;
      if (
        ![constants.MATCH_STATE_DRAFT, constants.MATCH_STATE_REGISTERING].includes(
          Number(row.state),
        )
      )
        throw new AppError(400, "invalid initial state");
      if (
        Number(row.state) === 1 &&
        (!row.start_time || row.start_time <= (runtime.clock?.() ?? Date.now()))
      )
        throw new AppError(400, "registering match requires a future start_time");
      row.current_player = 0;
      row.current_live_player = 0;
      await fillAward(row);
      try {
        validateAwardJSON(row.award_json);
      } catch (err) {
        throw new AppError(400, (err as { message: string }).message);
      }
      const ts = nowSec();
      row.create_time = ts;
      row.update_time = ts;
      const created = await store.insertMatch(row);
      await publish(constants.EVENT_MATCH_UPSERT, created);
      return created;
    },
    async update(id: unknown, body: MatchInput) {
      const old = await get(id);
      if (body.agent_id !== undefined && Number(body.agent_id) !== Number(old.agent_id))
        throw new AppError(403, "不能修改比赛所属代理");
      if (
        old.state === constants.MATCH_STATE_FINISHED ||
        old.state === constants.MATCH_STATE_CANCELLED
      ) {
        throw new AppError(400, "field locked after match started");
      }
      if (old.state === constants.MATCH_STATE_RUNNING) {
        const next = {
          championship_name: body.championship_name ?? old.championship_name,
          consults: body.consults ?? old.consults,
          update_time: nowSec(),
        };
        const saved = await store.updateMatch(id, next);
        await publish(constants.EVENT_MATCH_UPSERT, saved);
        return saved;
      }
      const row = await prepare({ ...pick(old), ...pick(body) });
      row.currency = row.currency || old.currency;
      row.room_type = row.room_type || old.room_type;
      row.state = old.state;
      row.current_player = old.current_player;
      row.current_live_player = old.current_live_player;
      row.create_time = old.create_time;
      row.update_time = nowSec();
      await fillAward(row);
      try {
        validateAwardJSON(row.award_json);
      } catch (err) {
        throw new AppError(400, (err as { message: string }).message);
      }
      const keys = MATCH_COLUMNS.filter((k) => k !== "create_time");
      const patch: Record<string, unknown> = {};
      for (const k of keys) {
        patch[k] = row[k];
      }
      const saved = await store.updateMatch(id, patch);
      await publish(constants.EVENT_MATCH_UPSERT, saved);
      return saved;
    },
    async changeState(id: unknown, to: unknown) {
      const old = await get(id);
      if (!constants.canTransitMatch(old.state as number, to as number)) {
        throw new AppError(400, "invalid match state");
      }
      const endTime =
        to === constants.MATCH_STATE_FINISHED || to === constants.MATCH_STATE_CANCELLED
          ? Date.now()
          : old.end_time;
      const saved = await store.updateMatch(id, {
        state: to,
        end_time: endTime,
        update_time: nowSec(),
      });
      await publish(constants.EVENT_MATCH_STATE, saved);
      return saved;
    },
  };
}
