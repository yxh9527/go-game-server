import {
  ROUND_LOCK_WAIT_MS,
  ROUND_SNAPSHOT_MS,
  type RoundStore,
  type RoundWork,
} from "../../slots/src/core/store";

interface StoredRound {
  value: string;
  dueAt?: number;
  expiresAt?: number;
  timer?: NodeJS.Timeout;
}

/** 同一玩家的等待者按进入顺序交接，超时者直接从队列移除。 */
function waitForTurn(queue: Set<() => void>): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const ready = () => {
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(() => {
    queue.delete(ready);
    reject(new Error("Slot round lock timed out"));
  }, ROUND_LOCK_WAIT_MS);
  queue.add(ready);
  return promise;
}

export class MemoryStore implements RoundStore {
  private readonly records = new Map<string, StoredRound>();
  private readonly queues = new Map<string, Set<() => void>>();
  private closed = false;

  /** 只有终态自动清理；后续局覆盖时必须同时撤销旧终态的定时器。 */
  private save(key: string, value: string | null, dueAt?: number): void {
    clearTimeout(this.records.get(key)?.timer);
    if (value === null) {
      this.records.delete(key);
    } else if (dueAt !== undefined) {
      this.records.set(key, { value, dueAt });
    } else {
      const expiresAt = Date.now() + ROUND_SNAPSHOT_MS;
      const timer = setTimeout(() => this.records.delete(key), ROUND_SNAPSHOT_MS);
      timer.unref?.();
      this.records.set(key, { value, expiresAt, timer });
    }
  }

  /** 不同玩家互不阻塞；回调成功或抛错都交接锁，已完成回调不能再保存。 */
  async locked<T>(key: string, work: RoundWork<T>): Promise<T> {
    let queue = this.queues.get(key);
    if (queue) await waitForTurn(queue);
    else {
      queue = new Set();
      this.queues.set(key, queue);
    }
    let active = true;
    try {
      if (this.closed) throw new Error("Slot round store closed");
      const record = this.records.get(key);
      const expired = record?.expiresAt !== undefined && record.expiresAt <= Date.now();
      if (expired) this.save(key, null);
      return await work(expired ? null : (record?.value ?? null), async (next, dueAt) => {
        if (!active || this.closed) throw new Error("Slot round lock lost");
        this.save(key, next, dueAt);
      });
    } finally {
      active = false;
      const next = queue.values().next().value;
      if (next) {
        queue.delete(next);
        next();
      } else {
        this.queues.delete(key);
      }
    }
  }

  /** 到期局不出队；同一截止时间按身份排序，与 Redis 有序集合的顺序一致。 */
  async due(now: number, limit: number): Promise<string[]> {
    if (this.closed) throw new Error("Slot round store closed");
    if (limit <= 0) return [];
    const due: [string, number][] = [];
    for (const [key, record] of this.records) {
      if (record.dueAt !== undefined && record.dueAt <= now) due.push([key, record.dueAt]);
    }
    due.sort(([a, x], [b, y]) => x - y || (a < b ? -1 : a > b ? 1 : 0));
    if (due.length > limit) due.length = limit;
    return due.map(([key]) => key);
  }

  /** 撤销终态清理任务并唤醒等待者，使其立即收到关停错误。 */
  async close(): Promise<void> {
    this.closed = true;
    for (const { timer } of this.records.values()) clearTimeout(timer);
    this.records.clear();
    for (const queue of this.queues.values()) {
      for (const ready of queue) ready();
      queue.clear();
    }
    this.queues.clear();
  }
}
