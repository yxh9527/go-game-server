import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { default: game } = await rel<typeof import("./HundredMahjongGame.ts")>(
  import.meta.url,
  "./HundredMahjongGame.ts",
  v,
);
export default game;
