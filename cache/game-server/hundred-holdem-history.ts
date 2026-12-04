import { rel } from "../../game-server/src/rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const history = await rel<typeof import("./hundred-history.ts")>(
  import.meta.url,
  "./hundred-history.ts",
  v,
);
export const { record, list, detail } = history;
