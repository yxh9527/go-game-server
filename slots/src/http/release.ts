import type { RequestHandler } from "express";
import { createServiceRelease } from "../../../shared/service-release";
import { createHttpHandlers, type SlotsRuntime } from "./handler";

/** HTTP 和后台回收共用版本选择器；一次请求或一批回收只取一次版本。 */
export async function createSlotsService(runtime: SlotsRuntime) {
  const entry = "slots/src/http/handler.ts";
  const base = await createHttpHandlers(runtime);
  const release = createServiceRelease(entry, base, async (raw) => {
    const module = raw as { createHttpHandlers: typeof createHttpHandlers };
    const handler = await module.createHttpHandlers(runtime);
    if (typeof handler !== "function" || typeof handler.sweep !== "function") {
      throw new TypeError(`Invalid slots handlers: ${entry}`);
    }
    return handler;
  }, { source: runtime.dev ? null : undefined, log: runtime.log });
  const http: RequestHandler = (req, res, next) => {
    const { id, value } = release.currentSelection();
    res.locals.releaseId = id;
    return value(req, res, next);
  };
  return { http, sweep: () => release.current().sweep() };
}
