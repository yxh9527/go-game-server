import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
export default (await rel<typeof import("./NiuniuGame.ts")>(import.meta.url, "./NiuniuGame.ts", v))
  .default;
