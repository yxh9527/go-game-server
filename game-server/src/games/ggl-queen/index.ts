import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
export default (
  await rel<typeof import("./GglQueenGame.ts")>(import.meta.url, "./GglQueenGame.ts", v)
).default;
