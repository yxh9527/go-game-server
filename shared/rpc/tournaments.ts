import type { GameRuntime } from "../types.ts";
import { createDataCenterStore } from "./implementations/prod/dataCenterStore.ts";
import { createRequire } from "node:module";
import type {
  TournamentRepository,
  DevelopmentTournamentExports,
} from "./types/tournament-store-types.ts";
const require = createRequire(import.meta.url);

// Tournament-specific persistence remains behind the unified RPC boundary.
export function tournamentStore(runtime: GameRuntime): TournamentRepository {
  if (runtime.env === "dev") {
    const { createDevTournamentStore } =
      require("../../cache/match/store.ts") as DevelopmentTournamentExports;
    return createDevTournamentStore(runtime);
  }
  return createDataCenterStore();
}
