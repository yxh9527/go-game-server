import type { GameRuntime } from "../../shared/types";
import type { Application, Request, Response, NextFunction } from "express";
import type {
  MatchHttpRuntime,
  MatchRouteWork,
  MatchRouteHandler,
  MatchRoutingRuntime,
  MatchHttpError,
} from "./types";
import express from "express";
import { ensureTournamentScheduler } from "./scheduler-loop";
import { createMatchDispatch } from "./match-release";
import { tournamentSnapshot } from "../../shared/tournament-snapshot";

export async function createApp(rawRuntime: GameRuntime): Promise<Application> {
  const runtime = rawRuntime as unknown as MatchHttpRuntime;
  const { createAdminScope } = await import("./admin-scope");
  const { matches, meta, tournaments } = await createMatchDispatch(rawRuntime);

  const app = express();
  app.locals.tournaments = tournaments;
  app.use(express.json({ limit: "2mb" }));
  app.get("/health", (_req, res) => {
    res.json({ code: 0, msg: "ok", data: { service: "match", env: runtime.env } });
  });

  const admin = express.Router();
  admin.use(createAdminScope(runtime));

  const wrap =
    (fn: MatchRouteWork): MatchRouteHandler =>
    (req, res, next) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };
  const { createGameServerDirectory } = await import("../../shared/game-server-routing");
  const instanceDirectory = () =>
    createGameServerDirectory(
      (runtime.bus?.redis || runtime.rpc?.bus?.redis)!,
      (rawRuntime as unknown as MatchRoutingRuntime).config,
    );
  admin.post(
    "/publications/all-agents",
    wrap(async (req, res) => {
      res.json({
        code: 0,
        msg: "ok",
        data: await matches.publishAll(
          req.body?.match || {},
          req.body?.requestId,
          req.body?.agents,
          async (id) => {
            const doc = await tournaments.inspect(id);
            return tournamentSnapshot(doc.row, doc.state);
          },
        ),
      });
    }),
  );
  admin.get(
    "/game-servers",
    wrap(async (_req, res) => {
      res.set("Cache-Control", "no-store").json({
        code: 0,
        msg: "ok",
        data: await instanceDirectory().list({ includeOffline: true }),
      });
    }),
  );
  admin.post(
    "/game-servers/:id/drain",
    wrap(async (req, res) => {
      res.json({
        code: 0,
        msg: "ok",
        data: await instanceDirectory().drain(req.params.id, req.body?.draining as boolean),
      });
    }),
  );

  admin.use(
    "/matches/:id",
    wrap(async (req, _res, next) => {
      const row = await matches.get(Number(req.params.id));
      if (Number(row.agent_id) !== req.adminAgentId)
        throw Object.assign(new Error("比赛不存在"), { status: 404 });
      req.adminMatch = row;
      next();
    }),
  );

  admin.get(
    "/matches",
    wrap(async (req, res) => {
      res
        .set("Cache-Control", "no-store")
        .json({ code: 0, msg: "ok", data: await tournaments.listAdmin(req.adminAgentId!) });
    }),
  );
  admin.get(
    "/matches/:id",
    wrap(async (req, res) => {
      res.json({ code: 0, msg: "ok", data: req.adminMatch });
    }),
  );
  admin.post(
    "/matches",
    wrap(async (req, res) => {
      res.json({
        code: 0,
        msg: "ok",
        data: await matches.create({ ...req.body, agent_id: req.adminAgentId }),
      });
    }),
  );
  admin.put(
    "/matches/:id",
    wrap(async (req, res) => {
      const { agent_id, ...patch } = req.body || {};
      res.json({
        code: 0,
        msg: "ok",
        data: await tournaments.update(Number(req.params.id), patch),
      });
    }),
  );
  admin.put(
    "/matches/:id/state",
    wrap(async (req, res) => {
      const to = Number(req.body?.state);
      if (to === 4) {
        const terminating =
          Number(req.adminMatch!.state) === 2 ||
          (Number(req.adminMatch!.state) === 4 && req.body?.reason !== undefined);
        const data = terminating
          ? await tournaments.terminate(Number(req.params.id), req.adminScope, req.body?.reason)
          : await tournaments.cancel(Number(req.params.id));
        res.json({ code: 0, msg: "ok", data });
        return;
      }
      if (to !== 1)
        throw Object.assign(new Error("开赛、比赛结束由调度与真实牌局结果驱动"), { status: 409 });
      res.json({
        code: 0,
        msg: "ok",
        data: await tournaments.openRegistration(Number(req.params.id)),
      });
    }),
  );
  admin.post(
    "/matches/:id/terminate",
    wrap(async (req, res) => {
      res.json({
        code: 0,
        msg: "ok",
        data: await tournaments.terminate(Number(req.params.id), req.adminScope, req.body?.reason),
      });
    }),
  );
  admin.put(
    "/matches/:id/pause",
    wrap(async (req, res) =>
      res.json({
        code: 0,
        msg: "ok",
        data: await tournaments.setPause(Number(req.params.id), req.body?.paused, req.adminScope!),
      }),
    ),
  );
  admin.post(
    "/matches/:id/archive",
    wrap(async (req, res) =>
      res.json({
        code: 0,
        msg: "ok",
        data: await tournaments.archive(Number(req.params.id), req.adminScope!),
      }),
    ),
  );
  admin.delete(
    "/matches/:id",
    wrap(async (req, res) =>
      res.json({ code: 0, msg: "ok", data: await tournaments.removeDraft(Number(req.params.id)) }),
    ),
  );

  admin.get(
    "/schedules",
    wrap(async (req, res) =>
      res.json({
        code: 0,
        msg: "ok",
        data: (await tournaments.listSchedules()).filter(
          (row) => Number(row.agent_id) === req.adminAgentId,
        ),
      }),
    ),
  );
  admin.post(
    "/schedules",
    wrap(async (req, res) =>
      res.json({
        code: 0,
        msg: "ok",
        data: await tournaments.saveSchedule(0, { ...req.body, agent_id: req.adminAgentId }),
      }),
    ),
  );
  admin.put(
    "/schedules/:id",
    wrap(async (req, res) => {
      const row = (await tournaments.listSchedules()).find(
        (row) =>
          Number(row.id) === Number(req.params.id) && Number(row.agent_id) === req.adminAgentId,
      );
      if (!row) throw Object.assign(new Error("排期不存在"), { status: 404 });
      res.json({
        code: 0,
        msg: "ok",
        data: await tournaments.saveSchedule(Number(req.params.id), {
          ...req.body,
          agent_id: req.adminAgentId,
        }),
      });
    }),
  );
  admin.get(
    "/matches/:id/runtime",
    wrap(async (req, res) =>
      res.json({ code: 0, msg: "ok", data: await tournaments.inspect(Number(req.params.id)) }),
    ),
  );
  app.post(
    "/internal/v1/tournament",
    wrap(async (req, res) => {
      const body = req.body || {},
        user = await tournaments.identify(body);
      if (body.action === "history") {
        res
          .set("Cache-Control", "no-store")
          .json({ code: 0, msg: "ok", data: await tournaments.history(user, body.query) });
        return;
      }
      if (body.action === "register")
        await tournaments.register(body.matchId, user, (body.paymentType ?? 2) as number);
      else if (body.action === "reenter")
        await tournaments.reenter(body.matchId, user, (body.paymentType ?? 2) as number);
      else if (body.action === "unregister") await tournaments.unregister(body.matchId, user);
      else if (body.action !== "snapshot")
        throw Object.assign(new Error("unknown tournament action"), { status: 400 });
      const data = await tournaments.snapshot(user);
      // Local services have separate memory buses. Production uses the existing
      // match channel and hall cache instead of querying templates per player.
      const metadata =
        runtime.env === "dev"
          ? {
              awards: await runtime.store.listAwards(),
              blinds: await runtime.store.listBlinds(),
            }
          : undefined;
      res.set("Cache-Control", "no-store").json({ code: 0, msg: "ok", data, metadata });
    }),
  );

  admin.get(
    "/tickets",
    wrap(async (_req, res) => {
      res.json({ code: 0, msg: "ok", data: await meta.listTickets() });
    }),
  );
  admin.post(
    "/tickets",
    wrap(async (req, res) => {
      res.json({ code: 0, msg: "ok", data: await meta.createTicket(req.body || {}) });
    }),
  );
  admin.put(
    "/tickets/:id",
    wrap(async (req, res) => {
      res.json({
        code: 0,
        msg: "ok",
        data: await meta.updateTicket(Number(req.params.id), req.body || {}),
      });
    }),
  );
  admin.delete(
    "/tickets/:id",
    wrap(async (req, res) =>
      res.json({ code: 0, msg: "ok", data: await meta.deleteTicket(Number(req.params.id)) }),
    ),
  );
  admin.post(
    "/tickets/:id/issue",
    wrap(async (req, res) =>
      res.json({
        code: 0,
        msg: "ok",
        data: await meta.issueTickets(Number(req.params.id), req.body || {}, req.adminScope!),
      }),
    ),
  );
  admin.get(
    "/ticket-rates",
    wrap(async (_req, res) => {
      res.json({ code: 0, msg: "ok", data: await meta.listRates() });
    }),
  );
  admin.put(
    "/ticket-rates",
    wrap(async (req, res) => {
      res.json({ code: 0, msg: "ok", data: await meta.upsertRate(req.body || {}) });
    }),
  );
  admin.get(
    "/awards",
    wrap(async (_req, res) => {
      res.json({ code: 0, msg: "ok", data: await meta.listAwards() });
    }),
  );
  admin.post(
    "/awards",
    wrap(async (req, res) => {
      res.json({ code: 0, msg: "ok", data: await meta.createAward(req.body || {}) });
    }),
  );
  admin.put(
    "/awards/:id",
    wrap(async (req, res) => {
      res.json({
        code: 0,
        msg: "ok",
        data: await meta.updateAward(Number(req.params.id), req.body || {}),
      });
    }),
  );
  admin.get(
    "/blinds",
    wrap(async (_req, res) => {
      res.json({ code: 0, msg: "ok", data: await meta.listBlinds() });
    }),
  );
  admin.post(
    "/blinds",
    wrap(async (req, res) => {
      res.json({ code: 0, msg: "ok", data: await meta.createBlinds(req.body || {}) });
    }),
  );
  admin.put(
    "/blinds/:id",
    wrap(async (req, res) => {
      res.json({
        code: 0,
        msg: "ok",
        data: await meta.updateBlinds(Number(req.params.id), req.body || {}),
      });
    }),
  );
  admin.delete(
    "/blinds/:id",
    wrap(async (req, res) =>
      res.json({ code: 0, msg: "ok", data: await meta.deleteBlinds(Number(req.params.id)) }),
    ),
  );

  app.use("/internal/v1/management", admin);
  app.use((rawError: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const err = rawError as MatchHttpError;
    const status = Number(err.status) || 500;
    if (status >= 500) {
      runtime.log.error(err);
    }
    res.status(status).json({ code: status, msg: err.message || "error" });
  });
  // Keep at most one tournament scheduler per runtime.
  if (
    typeof runtime.store?.listMatches === "function" &&
    runtime.config.tournament_scheduler !== false
  ) {
    const loop = (runtime.tournamentLoop ||= { busy: false, work: () => tournaments.tick() });
    ensureTournamentScheduler(loop, runtime.log);
  }
  return app;
}
