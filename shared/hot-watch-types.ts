/** Existing file watches and reload queues retain their original ownership.
 * T is the entry module's trusted export contract, checked at its caller. */
export interface SourceWatcher {
  close(): void;
  unref(): SourceWatcher;
}

export interface HotWatchOptions<T> {
  dir: string;
  extraDirs?: readonly string[];
  entry: string;
  skip?: (relative: string) => boolean;
  onReload: (module: T, version: string, reason: string) => void | PromiseLike<void>;
  log: { error(message: string, error: unknown): void };
}
