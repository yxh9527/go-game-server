import type { GameRuntime } from "../../shared/types";
import type { MatchOrchestrationRepository } from "./types";
import { createMatchService } from "./services/match";
import { createMetaService } from "./services/meta";
import { createTournamentTables } from "./tables";
import { createTournaments } from "./tournaments";

/** Construct business handlers only. The listener, tick loop, transports and repository are resident. */
export async function createMatchBusiness(rawRuntime: GameRuntime, repo: MatchOrchestrationRepository) {
  // Each production handler graph owns its table-control methods, not another Redis/RPC client.
  const runtime: GameRuntime = rawRuntime.env === "prod" ? Object.create(rawRuntime) : rawRuntime;
  runtime.tournamentTables ??= await createTournamentTables(runtime);
  const matches = await createMatchService(runtime);
  return {
    matches,
    meta: await createMetaService(runtime),
    tournaments: await createTournaments(runtime, matches, repo),
  };
}
