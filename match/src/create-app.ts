import type { GameRuntime } from "../../shared/types.ts";
import type { Application, Request, Response, NextFunction } from "express";
import type {
  MatchHttpRuntime,
  MatchRouteWork,
  MatchRouteHandler,
  MatchDirectoryExports,
  MatchRoutingRuntime,
  MatchHttpError,
} from "./http-types.ts";
import express from "express";
import { rel } from "../../shared/hot-import.ts";
import { installHotSourcePins } from "../../shared/hot-source-pins.ts";
import { ensureTournamentScheduler } from "./scheduler-loop.ts";
installHotSourcePins();

export async function createApp(rawRuntime: GameRuntime): Promise<Application> {
  const runtime = rawRuntime as unknown as MatchHttpRuntime;
  const v = runtime.hotVersion as string | number;
  if (runtime.env === "prod") {
    const { refreshDataAccess } = await rel<
      typeof import("../../shared/rpc/adapters/rpcAdapter.ts")
    >(import.meta.url, "../../shared/rpc/adapters/rpcAdapter.ts", v);
    await refreshDataAccess(rawRuntime);
  }
  const { createMatchService } = await rel<typeof import("./services/match.ts")>(
    import.meta.url,
    "./services/match.ts",
    v,
  );
  const { createMetaService } = await rel<typeof import("./services/meta.ts")>(
    import.meta.url,
    "./services/meta.ts",
    v,
  );
  const { createAdminScope } = await rel<typeof import("./admin-scope.ts")>(
    import.meta.url,
    "./admin-scope.ts",
    v,
  );
  const { adminPage } = await rel<typeof import("./admin-page.ts")>(
    import.meta.url,
    "./admin-page.ts",
    v,
  );
  const matches = await createMatchService(rawRuntime);
  const meta = await createMetaService(rawRuntime);
  const { createTournaments } = await rel<typeof import("./tournaments.ts")>(
    import.meta.url,
    "./tournaments.ts",
    v,
  );
  const tournaments = await createTournaments(rawRuntime, matches);
  if (!runtime.tournamentTables || runtime.managedTournamentTables) {
    const { createTournamentTables } = await rel<typeof import("./tables.ts")>(
      import.meta.url,
      "./tables.ts",
      v,
    );
    runtime.tournamentTables = await createTournamentTables(rawRuntime);
    runtime.managedTournamentTables = true;
  }

  const app = express();
  app.get("/admin", (_req, res) =>
    res.set("Cache-Control", "no-store").type("html").send(adminPage),
  );
  app.locals.tournaments = tournaments;
  app.use(express.json({ limit: "2mb" }));
  app.get("/health", (_req, res) => {
    res.json({ code: 0, msg: "ok", data: { service: "match", env: runtime.env, hotVersion: v } });
  });

  const admin = express.Router();
  admin.use(createAdminScope(runtime));

  const wrap =
    (fn: MatchRouteWork): MatchRouteHandler =>
    (req, res, next) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };
  const { createGameServerDirectory } = await rel<MatchDirectoryExports>(
    import.meta.url,
    "../../shared/game-server-routing.ts",
    v,
  );
  const instanceDirectory = () =>
    createGameServerDirectory(
      (runtime.bus?.redis || runtime.rpc?.bus?.redis)!,
      (rawRuntime as unknown as MatchRoutingRuntime).config,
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

  app.use("/admin/v1", admin);
  app.use((rawError: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const err = rawError as MatchHttpError;
    const status = Number(err.status) || 500;
    if (status >= 500) {
      runtime.log.error(err);
    }
    res.status(status).json({ code: status, msg: err.message || "error" });
  });
  // One resident timer; replace its callback on reload and never restart listeners.
  if (
    typeof runtime.store?.listMatches === "function" &&
    runtime.config.tournament_scheduler !== false
  ) {
    const loop = (runtime.tournamentLoop ||= { busy: false });
    loop.work = () => tournaments.tick();
    ensureTournamentScheduler(
      loop as import("./scheduler-loop.ts").TournamentScheduler,
      runtime.log,
    );
  }
  return app;
}
import { installHotResolver } from "../../shared/hot-loader.ts";
installHotResolver();
