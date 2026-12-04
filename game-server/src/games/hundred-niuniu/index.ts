import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { default: game } = await rel<typeof import("./HundredNiuniuGame.ts")>(
  import.meta.url,
  "./HundredNiuniuGame.ts",
  v,
);
export default game;
