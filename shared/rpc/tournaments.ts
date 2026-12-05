import type { GameRuntime, TournamentRepository, DevelopmentTournamentExports } from "../types";
import { createDataCenterStore } from "./implementations/prod/dataCenterStore";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// Tournament-specific persistence remains behind the unified RPC boundary.
export function tournamentStore(runtime: GameRuntime): TournamentRepository {
  if (runtime.env === "dev") {
    const { createDevTournamentStore } =
      require("../../cache/match/store") as DevelopmentTournamentExports;
    return createDevTournamentStore(runtime);
  }
  return createDataCenterStore();
}
