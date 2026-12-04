import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
export const { record, list, detail } = await rel<
  typeof import("../../core/hundred-card-history.ts")
>(import.meta.url, "../../core/hundred-card-history.ts", v);
