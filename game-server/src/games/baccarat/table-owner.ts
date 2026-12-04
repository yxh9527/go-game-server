import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
export const {
  REQUESTS,
  privilege,
  betAreas,
  snapshot,
  enter,
  canBet,
  afterBet,
  beforeRound,
  leave,
  handle,
} = await rel<typeof import("../../core/hundred-table-owner.ts")>(
  import.meta.url,
  "../../core/hundred-table-owner.ts",
  v,
);
