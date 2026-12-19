type Receipt = { stored?: boolean; code?: number; message?: string };
type Pending = {
  record: unknown;
  id: unknown;
  bytes: number;
  resolve: (value: Receipt) => void;
  reject: (error: unknown) => void;
};

const maxRecords = 8, maxBytes = 2 * 1024 * 1024, waitMs = 12;
const unavailable = (message: string, status = 503) => Object.assign(new Error(message), { status });

/** Coalesce room writes, but never acknowledge a proof before its SQL batch commits. */
export function createFairProofBatch(write: (records: readonly unknown[]) => Promise<unknown>) {
  const queue: Pending[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined, active = false, queuedBytes = 0;

  function schedule() {
    if (active || !queue.length) return;
    if (queue.length >= maxRecords || queuedBytes >= maxBytes) {
      if (timer) clearTimeout(timer);
      timer = undefined;
      void flush();
    } else if (!timer) {
      timer = setTimeout(() => { timer = undefined; void flush(); }, waitMs);
    }
  }

  async function flush() {
    active = true;
    const batch: Pending[] = [], ids = new Set<unknown>();
    let bytes = 0;
    for (const next of queue) {
      if (batch.length && (batch.length >= maxRecords || bytes + next.bytes > maxBytes || ids.has(next.id))) break;
      batch.push(next);
      ids.add(next.id);
      bytes += next.bytes;
    }
    queue.splice(0, batch.length);
    queuedBytes -= bytes;
    try {
      const response = await write(batch.map((item) => item.record)) as { results?: Receipt[] } | null;
      if (!Array.isArray(response?.results) || response.results.length !== batch.length)
        throw unavailable("Fair proof batch storage was not confirmed");
      for (const [i, item] of batch.entries()) {
        const receipt = response.results[i];
        if (receipt?.stored === true) item.resolve(receipt);
        else item.reject(unavailable(receipt?.message || "Fair proof storage was not confirmed",
          receipt?.code === 3 ? 400 : receipt?.code === 9 ? 409 : 503));
      }
    } catch (error) {
      for (const item of batch) item.reject(error);
    } finally {
      active = false;
      schedule();
    }
  }

  return async (record: unknown): Promise<Receipt> => {
    const serialized = JSON.stringify(record);
    if (!serialized) throw unavailable("Missing fair proof record", 400);
    const bytes = Buffer.byteLength(serialized);
    if (bytes > 500_000) throw unavailable("Fair proof exceeds size limit", 413);
    if (queue.length >= 256 || queuedBytes + bytes > 16 * 1024 * 1024)
      throw unavailable("Fair proof write queue is full");
    const snapshot = JSON.parse(serialized) as { proofId?: unknown } | null;
    return new Promise<Receipt>((resolve, reject) => {
      queue.push({ record: snapshot, id: snapshot?.proofId, bytes, resolve, reject });
      queuedBytes += bytes;
      schedule();
    });
  };
}
