export const ROUND_SNAPSHOT_MS = 60 * 60 * 1000;
export const ROUND_LOCK_WAIT_MS = 5000;

/** 每次保存立即生效：有毫秒截止时间的未完成局常驻，无截止时间的终态保留一小时，null 删除。 */
export type RoundWork<T> = (
  value: string | null,
  save: (value: string | null, dueAt?: number) => Promise<void>,
) => Promise<T>;

export interface RoundStore {
  /** 按序列化玩家身份串行读取和推进局状态，保存权限仅在本次回调内有效。 */
  locked<T>(key: string, work: RoundWork<T>): Promise<T>;
  /** 按截止时间取待回收身份，不出队；回收者重新加锁后须复核最新状态。 */
  due(now: number, limit: number): Promise<string[]>;
  /** 服务停止时释放持有的资源。 */
  close(): Promise<void>;
}
