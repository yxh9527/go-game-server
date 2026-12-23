import {
  SlotRpcError,
  type SlotBet,
  type SlotIdentity,
  type SlotQuery,
  type SlotRecord,
  type SlotsRpc,
  type SlotUser,
} from "./types";

/** 仅约定开发数据源；试玩会话、余额和内存账本均由 cache 注入。 */
interface DevWallet {
  session(token: string): SlotUser | undefined;
  player(owner: SlotIdentity): {
    receipts: ReadonlyMap<string, { cents: number } | false>;
    rounds: readonly SlotRecord[];
  };
  apply(bet: SlotBet): { cents: number } | false;
}

export class SlotsRpcDev implements SlotsRpc {
  private readonly wallet: DevWallet;

  /** 绑定本进程的试玩数据，不持有独立的玩家状态。 */
  constructor(wallet: DevWallet) {
    this.wallet = wallet;
  }

  /** 只接受已签发、属于当前游戏的有效试玩会话。 */
  async getUser(token: string, gameId: number) {
    const user = this.wallet.session(token);
    if (!user || user.gameId !== gameId) throw new SlotRpcError("INVALID_SESSION");
    return { ...user };
  }

  /** 查询原局对应阶段的凭证，false 是已拒付而非没有回执。 */
  async confirmSlotbet(bet: SlotBet): Promise<{ cents: number } | false | undefined> {
    return this.wallet.player(bet).receipts.get(`${bet.roundId}:${bet.phase}`);
  }

  /** 开发资金操作和最终历史写入共享同一次钱包事务。 */
  async doSlotbet(bet: SlotBet): Promise<{ cents: number } | false> {
    return this.wallet.apply(bet);
  }

  /** 列表和汇总共用相同身份及闭区间时间范围，只有列表分页。 */
  private records(query: SlotQuery) {
    return this.wallet.player(query).rounds.filter(({ bt }) => bt >= query.from && bt <= query.to);
  }

  /** 按开局时间倒序取整局，不能在免费旋转中间分页。 */
  async history(query: SlotQuery) {
    const start = (query.page - 1) * query.size;
    return this.records(query).slice(start, start + query.size);
  }

  /** 汇总按实际旋转计次数、按整局计扣款与派彩，金额为分。 */
  async summary(query: SlotQuery) {
    const records = this.records(query);
    let count = 0,
      debit = 0,
      payout = 0;
    for (const record of records) {
      count += record.bd.length;
      debit += Math.round(record.gtba * 100);
      payout += Math.round(record.gtwa * 100);
    }
    const last = records[0]?.bd.at(-1);
    return { count, debit, payout, lastId: last?.tid ?? "0", lastTime: last?.bt ?? 0 };
  }
}
