import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
export default (
  await rel<typeof import("./GglMjhlGame.ts")>(import.meta.url, "./GglMjhlGame.ts", v)
).default;
