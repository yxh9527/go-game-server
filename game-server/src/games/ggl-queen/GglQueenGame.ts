import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { GglGame } = await rel<typeof import("../ggl-core/GglGame.ts")>(
  import.meta.url,
  "../ggl-core/GglGame.ts",
  v,
);
const { default: config } = await rel<typeof import("./config.ts")>(
  import.meta.url,
  "./config.ts",
  v,
);

export class GglQueenGame extends GglGame {
  constructor() {
    super(config);
  }
}

export default new GglQueenGame();
