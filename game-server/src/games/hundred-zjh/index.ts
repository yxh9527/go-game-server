import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { default: game } = await rel<typeof import("./HundredZjhGame.ts")>(
  import.meta.url,
  "./HundredZjhGame.ts",
  v,
);
export default game;
