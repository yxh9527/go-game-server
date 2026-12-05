import { createRequire } from "node:module";
import type { Writable } from "node:stream";

export type PinoRollOptions = {
  file: string;
  size?: string;
  frequency?: "daily" | "hourly";
  dateFormat?: string;
  mkdir?: boolean;
  /** SonicBoom 的攒批阈值，字节数不到就等下一次 flush。 */
  minLength?: number;
};

export type PinoRollDestination = Writable & {
  file?: string;
  flush?: (callback?: (error?: Error | null) => void) => void;
  flushSync?: () => void;
  closed?: boolean;
  destroyed?: boolean;
};

const require = createRequire(import.meta.url);

/** pino-roll 是 CJS 包，这里统一加载，日志服务和本地滚动文件共用同一份实现。 */
export const buildPinoRoll = require("pino-roll") as (
  options: PinoRollOptions,
) => Promise<PinoRollDestination>;
