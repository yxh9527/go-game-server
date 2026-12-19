import type {
  ScratchEngineContext,
  ScratchTicketService,
  ScratchRpcRequest,
  ScratchRpcSnapshot,
  ScratchRpcScope,
  ScratchRpcInput,
  ScratchRpcOperation,
  ScratchRpcRawTicket,
  ScratchRpcResponse,
  ScratchRpcIssuedResponse,
  ScratchRpcGateway,
  ScratchRpcResident,
  ScratchRpcRoutes,
  ScratchRpcTable,
  ScratchRpcContext,
  ScratchRpcAccepted,
  ScratchRpcError,
} from "./types";
import { randomUUID } from "node:crypto";
import { ERROR } from "./rules";
import { list as persistedHistory } from "./history";
import { prepareScratchRevealCandidates } from "./control-plan";

const ownerKey = Symbol.for("gogame.scratch.rpc.tasks.v1");
const MAX_ACCOUNT_TASKS = 8,
  MAX_PENDING_TASKS = 256;
const uncertain = (rawError: unknown) => {
  const error = rawError as ScratchRpcError;
  return error?.uncertain || [1, 2, 4, 13, 14].includes(Number(error?.code));
};
const fail = (message: string | undefined, code: number = ERROR.STORAGE) =>
  Object.assign(new Error(message), { code });
const publicTicket = (ticket: unknown) =>
  ticket &&
  typeof ticket === "object" &&
  !Array.isArray(ticket) &&
  Object.keys(ticket).every((key) => ["serialFull", "faceValue", "gglKind"].includes(key));
function requestSnapshot(rawBody: unknown): ScratchRpcSnapshot {
  const body = rawBody as Record<string, unknown>;
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw fail("Invalid scratch request", ERROR.INVALID);
  const copy: ScratchRpcRequest = {};
  for (const field of [
    "kind",
    "faceValue",
    "revealMode",
    "serialFull",
    "purchaseMode",
    "searchType",
    "bookTail",
    "ticketTail",
    "bookId7List",
    "serialFulls",
  ] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (field === "bookId7List" || field === "serialFulls") {
      if (
        !Array.isArray(value) ||
        value.length > 100 ||
        value.some((item: unknown) => typeof item !== "string" || item.length > 80)
      )
        throw fail("Invalid scratch ticket selection", ERROR.INVALID);
      copy[field] = Object.freeze(value.slice() as string[]);
    } else if (field === "faceValue") {
      if (!Number.isSafeInteger(value) || (value as number) <= 0)
        throw fail("Invalid scratch denomination", ERROR.INVALID);
      copy[field] = value as number;
    } else {
      if (typeof value !== "string" || value.length > 160)
        throw fail("Invalid scratch request", ERROR.INVALID);
      copy[field] = value;
    }
  }
  return Object.freeze(copy);
}
function configSnapshot(table: ScratchRpcTable) {
  const config = table.config,
    profile = config.reelProfile;
  // Ordinary reel configs are deeply frozen and can reuse their sampler.
  // Mutable caller configs need their own input snapshot across RPC waits.
  const frozen =
    profile &&
    Object.isFrozen(profile) &&
    Array.isArray(profile.strips) &&
    Object.isFrozen(profile.strips) &&
    profile.strips.every(Object.isFrozen);
  return {
    ...config,
    denominations: Object.isFrozen(config.denominations) ? config.denominations : config.denominations.slice(),
    winMultipliers: Object.isFrozen(config.winMultipliers) ? config.winMultipliers : Object.freeze(config.winMultipliers.slice()),
    reelProfile: frozen ? profile : structuredClone(profile),
  };
}

function sameSchedule(value: unknown, configured: readonly number[]): boolean {
  return Array.isArray(value) && value.length === configured.length &&
    configured.every((entry, i) => value[i] === entry);
}

function validateState(result: ScratchRpcResponse, config: ScratchRpcTable["config"]) {
  if (
    result.code !== 0 ||
    !sameSchedule(result.denominations, config.denominations) ||
    !sameSchedule(result.winMultipliers, config.winMultipliers) ||
    !Array.isArray(result.pendingTickets) ||
    result.pendingTickets.some((ticket: ScratchRpcRawTicket) =>
      !publicTicket(ticket) ||
      typeof ticket.serialFull !== "string" ||
      !config.denominations.includes(ticket.faceValue as number) ||
      ticket.gglKind !== config.ticketKind.toUpperCase())
  ) throw fail("Scratch state disagrees with the configured game");
}

export function createRpcScratchTickets(
  rawCommon: ScratchRpcGateway,
  { routes }: ScratchRpcRoutes,
) {
  const common = rawCommon as ScratchRpcResident;
  const owner = (common[ownerKey] ||= {
    tasks: new Map<string, Promise<unknown>>(),
    pendingCounts: new Map<string, number>(),
    pendingTotal: 0,
  });
  function scope(ctx: ScratchRpcContext): ScratchRpcScope {
    const { table, session } = ctx,
      route = routes.resolve(table.cfg.game_number),
      level = table.cfg.finance_level;
    if (
      !table.config.roomTypes.includes(table.roomType) ||
      !Number.isInteger(level) ||
      (level as number) < 0 ||
      !session?.userId ||
      !session.currency
    )
      throw fail("Trusted scratch routing and pool level required");
    return {
      agent: Number(session.agentId),
      userId: Number(session.userId),
      gameId: route.number,
      level: level as number,
      currency: session.currency,
      roomId: table.roomId,
      gameRoomId: table.gameRoomId,
      roomType: table.roomType,
      kind: table.config.ticketKind,
    };
  }
  function run<T>(
    ctx: ScratchRpcContext,
    work: (request: ScratchRpcSnapshot | undefined) => T | PromiseLike<T>,
    body?: unknown,
  ): Promise<T> {
    const key = ctx.session.agentId + ":" + ctx.session.userId + ":" + ctx.session.currency,
      before = owner.tasks.get(key),
      count = owner.pendingCounts.get(key) || 0;
    if (count >= MAX_ACCOUNT_TASKS || owner.pendingTotal >= MAX_PENDING_TASKS)
      return Promise.reject(fail("刮奖请求处理中，请稍后重试"));
    let request: ScratchRpcSnapshot | undefined, admitted: string;
    try {
      request = body === undefined ? undefined : requestSnapshot(body);
      admitted = JSON.stringify(scope(ctx));
    } catch (error) {
      return Promise.reject(error);
    }
    owner.pendingCounts.set(key, count + 1);
    owner.pendingTotal++;
    const task = (before || Promise.resolve())
      .catch(() => {})
      .then(() => {
        if (JSON.stringify(scope(ctx)) !== admitted)
          throw fail("原请求账户或房间已变化，请重新操作");
        return work(request);
      });
    owner.tasks.set(key, task);
    const done = () => {
      if (owner.tasks.get(key) === task) owner.tasks.delete(key);
      const remaining = owner.pendingCounts.get(key)! - 1;
      if (remaining) owner.pendingCounts.set(key, remaining);
      else owner.pendingCounts.delete(key);
      owner.pendingTotal--;
    };
    task.then(done, done);
    return task;
  }
  async function call(operation: ScratchRpcOperation, input: ScratchRpcInput) {
    try {
      return await common.scratch(operation, input);
    } catch (rawError) {
      const error = rawError as ScratchRpcError;
      if (uncertain(error) || error?.businessCode === 3) {
        try {
          await common.scratch("state", scopeOnly(input));
          return await common.scratch(operation, input);
        } catch (retryError) {
          throw fail("Scratch financial result requires confirmation");
        }
      }
      throw fail(error.message, error.businessCode === 9 ? ERROR.BALANCE : ERROR.STORAGE);
    }
  }
  function scopeOnly(input: ScratchRpcInput): ScratchRpcScope {
    const { agent, userId, gameId, level, currency, roomId, gameRoomId, roomType, kind } = input;
    return { agent, userId, gameId, level, currency, roomId, gameRoomId, roomType, kind };
  }
  async function refresh<T extends ScratchRpcResponse>(
    ctx: ScratchRpcContext,
    result: T,
    input: ScratchRpcScope,
  ) {
    const matches = () =>
      !input ||
      (Number(ctx.session.agentId) === input.agent &&
        Number(ctx.session.userId) === input.userId &&
        ctx.session.currency === input.currency);
    if (!matches()) throw fail("原请求账户已变化，请刷新钱包");
    await ctx.runtime.wallet.load(ctx.session);
    if (!matches()) throw fail("原请求账户已变化，请刷新钱包");
    return { ...result, walletAmount: Number(ctx.session.wallet) };
  }
  async function issue(
    ctx: ScratchRpcContext,
    body: ScratchRpcSnapshot,
    direct: boolean,
    accepted?: ScratchRpcAccepted,
  ) {
    ctx.runtime.wallet.guardExternalMoney(ctx.session);
    const { input, config, ticketRules } = accepted || {
      input: scope(ctx), config: configSnapshot(ctx.table), ticketRules: ctx.table.ticketRules,
    },
      state = await call("state", input);
    validateState(state, config);
    if (direct && state.pendingTickets?.length)
      throw fail("Restore purchased tickets before buying another");
    let refs: readonly string[] | null | undefined, serials: readonly string[] | null | undefined;
    if (direct) {
      const allocation = await call("allocate", input);
      refs = allocation.matchedSerials?.slice(0, 1);
      serials = refs;
    } else {
      const book = body.purchaseMode === "FULL_BOOK";
      refs = book ? body.bookId7List : body.serialFulls;
      if (
        !Array.isArray(refs) ||
        !refs.length ||
        refs.length > (book ? 5 : 100) ||
        refs.some((ref: unknown) => typeof ref !== "string" || ref.length > 80) ||
        new Set<string>(refs).size !== refs.length
      )
        throw fail("Invalid scratch ticket selection", ERROR.INVALID);
      if (book) {
        // The authority's serial checksum is SHA-256(prefix)[0] % 10.
        const { createHash } = await import("node:crypto");
        serials = (refs as readonly string[]).flatMap((ref) =>
          Array.from({ length: 20 }, (_, i) => {
            const prefix = ref + "-" + String(i + 1).padStart(2, "0");
            return prefix + "-" + (createHash("sha256").update(prefix).digest()[0] % 10);
          }),
        );
      } else serials = (refs as readonly string[]).slice();
    }
    if (!serials?.length || serials.length > 100)
      throw fail("No eligible scratch tickets", ERROR.INVALID);
    // Purchase only transfers ownership; outcome is decided per ticket at reveal.
    const result = await call("issue", {
      ...input,
      requestId: "scratch-" + randomUUID(),
      faceValue: body.faceValue,
      refs,
      purchaseMode: direct ? "RANDOM_SINGLE" : body.purchaseMode,
    });
    if (
      result.code !== 0 ||
      !Array.isArray(result.newTickets) ||
      result.newTickets.length !== serials.length ||
      result.newTickets.some(
        (ticket: ScratchRpcRawTicket, i: number) =>
          !publicTicket(ticket) ||
          ticket.serialFull !== serials![i] ||
          ticket.faceValue !== body.faceValue ||
          ticket.gglKind !== input.kind.toUpperCase(),
      )
    )
      throw fail("Scratch authority returned an invalid paid ticket set");
    return refresh(ctx, result as ScratchRpcIssuedResponse, input);
  }
  return Object.freeze({
    authoritative: true,
    state(rawCtx: ScratchEngineContext) {
      const ctx = rawCtx as ScratchRpcContext;
      return run(ctx, async () => {
        const input = scope(ctx),
          config = configSnapshot(ctx.table),
          result = await call("state", input);
        validateState(result, config);
        return refresh(ctx, result, input);
      });
    },
    search(rawCtx: ScratchEngineContext, body: unknown) {
      const ctx = rawCtx as ScratchRpcContext;
      return run(
        ctx,
        (request) =>
          call("search", {
            ...scope(ctx),
            searchType: request!.searchType,
            bookTail: request!.bookTail,
            ticketTail: request!.ticketTail || "",
          }),
        body,
      );
    },
    purchase(rawCtx: ScratchEngineContext, body: unknown) {
      const ctx = rawCtx as ScratchRpcContext;
      return run(ctx, (request) => issue(ctx, request!, false), body);
    },
    reveal(rawCtx: ScratchEngineContext, body: unknown) {
      const ctx = rawCtx as ScratchRpcContext;
      return run(
        ctx,
        async (request) => {
          const body = request!,
            input = scope(ctx),
            config = configSnapshot(ctx.table),
            ticketRules = ctx.table.ticketRules;
          ctx.runtime.wallet.guardExternalMoney(ctx.session);
          let serial: unknown = body.serialFull;
          let faceValue: number;
          if (body.revealMode === "RANDOM_BUY_REVEAL") {
            if (serial !== "")
              throw fail("Immediate scratch request contains a serial", ERROR.INVALID);
            const issued = (await issue(ctx, body, true, { input, config, ticketRules })).newTickets[0];
            serial = issued.serialFull;
            faceValue = issued.faceValue as number;
          } else if (body.revealMode !== "SPECIFIED")
            throw fail("Invalid scratch reveal mode", ERROR.INVALID);
          else {
            // SPECIFIED ignores a later client price and always uses the paid ticket.
            if (typeof serial !== "string" || !serial || serial.length > 80)
              throw fail("Invalid owned ticket serial", ERROR.INVALID);
            const state = await call("state", input);
            validateState(state, config);
            const owned = (state.pendingTickets as ScratchRpcRawTicket[] | undefined)?.find(
              (ticket) => ticket.serialFull === serial,
            );
            if (!owned || !Number.isSafeInteger(owned.faceValue) || (owned.faceValue as number) <= 0)
              throw fail("Owned ticket face value unavailable", ERROR.INVALID);
            faceValue = owned.faceValue as number;
          }
          if (typeof serial !== "string" || !serial || serial.length > 80)
            throw fail("Invalid owned ticket serial", ERROR.INVALID);
          if (!Number.isSafeInteger(faceValue) || faceValue <= 0)
            throw fail("Owned ticket face value unavailable", ERROR.INVALID);
          // Reveal uploads NATURAL+LOSE(+WIN) candidates; Lottery selects by pool.
          const candidates = prepareScratchRevealCandidates(
            ticketRules,
            config,
            faceValue as number,
            serial,
            { roundIdPrefix: "ggl-reveal-" + randomUUID() + "-" },
          );
          const result = await call("reveal", {
            ...input,
            serialFull: serial,
            candidates,
          });
          const prize = ticketRules.evaluate(result.huMask, config);
          if (
            result.code !== 0 ||
            result.serialFull !== serial ||
            !config.denominations.includes(result.faceValue as number) ||
            result.huCount !== prize.huCount ||
            result.multiplier !== prize.multiplier ||
            result.winAmount !== (result.faceValue as number) * prize.multiplier ||
            result.gglKind !== input.kind.toUpperCase() ||
            !Number.isSafeInteger(result.purchaseRoomId) ||
            (result.purchaseRoomId as number) <= 0 ||
            !Number.isSafeInteger(result.claimedAt) ||
            (result.claimedAt as number) <= 0
          )
            throw fail("Scratch prize response disagrees with the paid ticket");
          return refresh(ctx, result, input);
        },
        body,
      );
    },
    history(rawCtx: ScratchEngineContext) {
      const ctx = rawCtx as ScratchRpcContext;
      return run(ctx, async () => {
        return (await persistedHistory({ ...ctx, financialGameId: scope(ctx).gameId })).winInfo;
      });
    },
  } satisfies ScratchTicketService);
}
