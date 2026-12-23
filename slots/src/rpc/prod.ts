import { createHash } from "node:crypto";
import { prodDeps } from "../../../shared/rpc/implementations/prod/prodDeps";
import type { GatewayAuthResponse, GatewayLoginResponse } from "../../../shared/types";
import {
  SlotRpcError,
  type SlotBet,
  type SlotIdentity,
  type SlotQuery,
  type SlotRecord,
  type SlotSummary,
  type SlotsRpc,
  type SlotUser,
} from "./types";
import { getDataCenterClient } from "../../../shared/rpc/utils/dataCenterGrpc";
import { getGogameStorageClient } from "../../../shared/rpc/utils/gogameStorageGrpc";
import { getLotteryClient } from "../../../shared/rpc/utils/lotteryGrpc";
import { currencyToScore } from "../../../shared/rpc/implementations/prod/commonRpcProd";

/** 仅接受服务端 uint32 身份。 */
function validId(id: unknown): id is number {
  return typeof id === "number" && Number.isInteger(id) && id > 0 && id <= 0xffffffff;
}

/** 资金分值与时间戳不接受小数或越界整数。 */
function validAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** 取可信玩家、代理、币种和游戏作为统一隔离键。 */
function identity({ userId, agentId, currencyType, gameId }: SlotIdentity) {
  if (!validId(userId) || !validId(agentId) || !validId(gameId) || !currencyType.trim())
    throw new Error("Invalid slot identity");
  return { userId, agentId, currencyType, gameId };
}

/** 所有外部回执均须绑定原请求身份。 */
function matches(value: unknown, key: SlotIdentity): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    row.userId === key.userId &&
    row.agentId === key.agentId &&
    row.gameId === key.gameId &&
    row.currencyType === key.currencyType
  );
}

/** 固定资金请求的字段顺序，同一阶段重送时保持摘要不变。 */
function transaction(bet: SlotBet) {
  const { roundId, phase, account, debit, payout, reserve, refund, complete, record } = bet;
  const key = { ...identity(bet), roundId, phase };
  if (
    !roundId ||
    !account ||
    record.tid !== roundId ||
    record.gid !== key.gameId ||
    record.cc !== key.currencyType ||
    typeof complete !== "boolean" ||
    !validAmount(debit) ||
    !validAmount(payout) ||
    !validAmount(reserve) ||
    !validAmount(refund) ||
    (phase !== "paid" && phase !== "settle") ||
    (phase === "settle" && !complete)
  )
    throw new Error("Invalid slot transaction");
  const payload = { ...key, account, debit, payout, reserve, refund, complete, record };
  // 服务端按 key 持久化并回显原请求摘要，同键异报文不能复用已提交的回执。
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return { key, payload, digest };
}

/** 验证回执局号与扣款或结清阶段。 */
function checkedReceipt(response: unknown, bet: SlotBet) {
  if (!matches(response, bet) || response.roundId !== bet.roundId || response.phase !== bet.phase)
    throw new Error("Slot receipt identity mismatch");
  return response;
}

/** 仅明确未扣款的奖池拒付允许整局重算。 */
function outcome(
  receipt: Record<string, unknown>,
  bet: SlotBet,
  digest: string,
): false | { cents: number } {
  if (receipt.digest !== digest) throw new Error("Slot receipt request mismatch");
  if (receipt.status === "COMMITTED" && receipt.code === 0 && validAmount(receipt.cents))
    return { cents: receipt.cents };
  // REJECTED 是资金端确认未发生任何扣款或预占的终态，gRPC 异常不参与判断。
  if (receipt.status === "REJECTED" && bet.phase === "paid" && !("cents" in receipt)) {
    if (receipt.code === 8) return false;
    if (receipt.code === 9) throw new SlotRpcError("INSUFFICIENT_BALANCE");
  }
  throw new Error("Unconfirmed slot transaction");
}

/** 历史详情必须属于本次查询的时间段、游戏和币种。 */
function validRecord(record: SlotRecord, query: SlotQuery): boolean {
  return (
    record &&
    typeof record.tid === "string" &&
    record.tid.length > 0 &&
    record.gid === query.gameId &&
    record.cc === query.currencyType &&
    validAmount(record.bt) &&
    record.bt >= query.from &&
    record.bt <= query.to &&
    Number.isFinite(record.gtba) &&
    Number.isFinite(record.gtwa) &&
    Number.isFinite(record.gtwla) &&
    Number.isInteger(record.mgcc) &&
    Number.isInteger(record.fscc) &&
    Array.isArray(record.ge) &&
    record.ge.every(Number.isInteger) &&
    Array.isArray(record.bd) &&
    record.bd.length > 0 &&
    record.bd.every(
      (detail) =>
        detail &&
        typeof detail.tid === "string" &&
        validAmount(detail.bt) &&
        Number.isFinite(detail.tba) &&
        Number.isFinite(detail.twla) &&
        Number.isFinite(detail.bl) &&
        detail.gd &&
        typeof detail.gd === "object",
    )
  );
}

export class SlotsRpcProd implements SlotsRpc {
  private readonly dataCenter: typeof getDataCenterClient;
  private readonly lottery: typeof getLotteryClient;
  private readonly storage: typeof getGogameStorageClient;

  /** 复用服务发现、独立存储凭证和按代理的余额路由。 */
  constructor(
    dataCenter = getDataCenterClient,
    lottery = getLotteryClient,
    storage = getGogameStorageClient,
  ) {
    this.dataCenter = dataCenter;
    this.lottery = lottery;
    this.storage = storage;
  }

  /** 校验游戏权限，以已验证用户重新取得代理、币种和钱包分值。 */
  async getUser(token: string, gameId: number): Promise<SlotUser> {
    if (!token.trim() || !validId(gameId)) throw new SlotRpcError("INVALID_SESSION");
    const client = await this.dataCenter();
    const auth = await client.authenticate<GatewayAuthResponse>({ token, gameId });
    if (auth.code === 5 || auth.code === 6 || auth.code === 7 || (auth.code === 0 && !auth.success))
      throw new SlotRpcError("INVALID_SESSION");
    const { userId } = auth;
    if (auth.code !== 0 || auth.success !== true || !validId(userId))
      throw new Error(`Slot authentication failed: ${auth.code}`);
    const { code, profile } = await client.getLoginData<GatewayLoginResponse>({ userId });
    if (
      code !== 0 ||
      !profile ||
      profile.userId !== userId ||
      !validId(profile.agentId) ||
      !profile.userName?.trim() ||
      typeof profile.currency !== "object" ||
      !profile.currency?.symbol?.trim()
    )
      throw new Error("Invalid slot login profile");
    const {
      agentId,
      userName: account,
      currency: { symbol: currencyType },
    } = profile;
    const wallet = await this.lottery(agentId);
    const balance = await wallet.getBalance({ userId });
    if (balance.code !== 0) throw new Error(`Slot balance rejected: ${balance.code}`);
    const cents = currencyToScore(balance.currency);
    if (String(cents) !== String(balance.currencyCent))
      throw new Error("Slot balance units disagree");
    return { userId, agentId, gameId, currencyType, account, cents };
  }

  /** 向 PG 专属资金操作提交下注或结清，并核验回执。 */
  async doSlotbet(bet: SlotBet): Promise<false | { cents: number }> {
    const { payload, digest } = transaction(bet);
    const client = await this.storage();
    const receipt = checkedReceipt(await client.call("doSlotbet", { ...payload, digest }), bet);
    return outcome(receipt, bet, digest);
  }

  /** 只查询原交易；不明确的状态不得当作不存在。 */
  async confirmSlotbet(bet: SlotBet): Promise<false | { cents: number } | undefined> {
    const { key, digest } = transaction(bet);
    const client = await this.storage();
    const receipt = checkedReceipt(await client.call("getSlotbet", key), bet);
    if (
      receipt.status === "NOT_FOUND" &&
      !("digest" in receipt) &&
      !("code" in receipt) &&
      !("cents" in receipt)
    )
      return undefined;
    return outcome(receipt, bet, digest);
  }

  /** 列表和汇总共用可信范围、同一 data-center 操作和固定 180 秒缓存。 */
  private async queryHistory<T>(
    query: SlotQuery,
    summary: boolean,
    parse: (response: Record<string, unknown>) => T,
  ): Promise<T> {
    const key = identity(query);
    const { from, to, page, size } = query;
    if (
      !validAmount(from) ||
      !validAmount(to) ||
      to < from ||
      !validId(page) ||
      page > 0x7fffffff ||
      !validId(size) ||
      size > 100
    )
      throw new Error("Invalid slot history query");
    const input = summary ? { ...key, from, to, summary: true } : { ...key, from, to, page, size };
    const cacheKey = "gogame:slots:history:" + JSON.stringify(input);
    const cache = prodDeps.redis;
    const cached = await cache?.get(cacheKey);
    const response: unknown = cached
      ? JSON.parse(cached)
      : await (await this.storage()).call("slotHistory", input);
    if (!matches(response, key)) throw new Error("Invalid slot history response");
    const result = parse(response);
    if (!cached && cache) await cache.set(cacheKey, JSON.stringify(response), "EX", 180);
    return result;
  }

  /** 按页取整局详情，不把未完成主旋转当作最终注单。 */
  history(query: SlotQuery): Promise<SlotRecord[]> {
    return this.queryHistory(query, false, ({ records }) => {
      if (!Array.isArray(records) || records.length > query.size)
        throw new Error("Invalid slot history response");
      for (const record of records) {
        if (!validRecord(record, query)) throw new Error("Invalid slot history record");
        const last = record.bd.at(-1)?.gd;
        if (last?.nst !== 1) throw new Error("Unfinished slot history record");
      }
      return records;
    });
  }

  /** 汇总由权威端一次聚合，不分页拉取或累加不同时间的快照。 */
  summary(query: SlotQuery): Promise<SlotSummary> {
    return this.queryHistory(query, true, ({ summary }) => {
      if (!summary || typeof summary !== "object") throw new Error("Invalid slot summary");
      const { count, debit, payout, lastId, lastTime } = summary as SlotSummary;
      if (
        ![count, debit, payout, lastTime].every(validAmount) ||
        typeof lastId !== "string" ||
        !/^\d{1,20}$/.test(lastId) ||
        (!count && (lastTime || debit || payout || lastId !== "0"))
      )
        throw new Error("Invalid slot summary");
      return { count, debit, payout, lastId, lastTime };
    });
  }
}
