import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { TurntableGame } = await rel<typeof import("../../core/TurntableGame.ts")>(
  import.meta.url,
  "../../core/TurntableGame.ts",
  v,
);
const { default: config } = await rel<typeof import("./config.ts")>(
  import.meta.url,
  "./config.ts",
  v,
);
export default new TurntableGame(config);
