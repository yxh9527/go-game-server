import express from "express";
import type { RequestHandler } from "express";
import { createServiceRelease } from "./service-release";
import type { Logger } from "./types";

function isHandler(value: unknown): value is RequestHandler {
  return typeof value === "function";
}

/** Capture one stack at admission, before any asynchronous middleware (including body parsing). */
export function releaseHttpHandler(
  entry: string,
  production: boolean,
  base: RequestHandler,
  args: readonly unknown[],
  { before, log, exposeReleaseId }: {
    before?: RequestHandler;
    log?: Pick<Logger, "warn" | "info">;
    exposeReleaseId?: boolean;
  } = {},
): RequestHandler {
  const stack = (handler: RequestHandler) =>
    before ? express.Router().use(before, handler) : handler;
  const initial = stack(base);
  if (!production || !process.env.GOGAME_GAME_RELEASES) {
    if (!exposeReleaseId) return initial;
    return (req, res, next) => {
      res.locals.releaseId = "base";
      return initial(req, res, next);
    };
  }

  const release = createServiceRelease(entry, initial, async (module) => {
    if (
      !module ||
      typeof module !== "object" ||
      !("createHttpHandlers" in module) ||
      typeof module.createHttpHandlers !== "function"
    ) {
      throw new TypeError(`${entry} must export createHttpHandlers`);
    }
    const handler: unknown = await module.createHttpHandlers(...args);
    if (!isHandler(handler)) throw new TypeError(`${entry} did not return an HTTP handler`);
    return stack(handler);
  }, { log });
  return (req, res, next) => {
    release.currentSelection().then(({ id, value }) => {
      if (exposeReleaseId) res.locals.releaseId = id;
      return value(req, res, next);
    }).catch(next);
  };
}
