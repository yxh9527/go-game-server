import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
export default (
  await rel<typeof import("./BlackjackGame.ts")>(import.meta.url, "./BlackjackGame.ts", v)
).default;
