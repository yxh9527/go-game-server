export type SeatFundingMode = "carry-wager" | "carry-net" | "wallet";
export type SeatFundingRule = SeatFundingMode | {
  readonly default: SeatFundingMode;
  readonly byPlayMode: Readonly<Record<number, SeatFundingMode>>;
};

export function resolveSeatFunding(rule: SeatFundingRule = "carry-wager", playMode?: number): SeatFundingMode {
  if (typeof rule !== "object") return rule;
  return playMode !== undefined && Object.hasOwn(rule.byPlayMode, playMode)
    ? rule.byPlayMode[playMode] : rule.default;
}

// Resident Lottery authorization, independent of the gameplay bundle. A room
// type's default covers future play modes too; only explicit exceptions differ.
const cashSeatRoutes = new Map<number, SeatFundingRule>([
  [19, "carry-wager"], [24, "carry-net"], [25, "carry-wager"], [26, "carry-net"],
  [27, "carry-net"], [28, "carry-net"], [30, "carry-net"],
  [31, { default: "carry-wager", byPlayMode: { 1: "wallet" } }], [32, "carry-wager"],
]);

export function authorizedSeatFundingMode(roomType: number, playMode?: number): SeatFundingMode | undefined {
  const rule = cashSeatRoutes.get(roomType);
  return rule === undefined ? undefined : resolveSeatFunding(rule, playMode);
}

export function assertCompatibleSeatFunding(roomType: number, candidate: SeatFundingRule = "carry-wager"): void {
  const expected = cashSeatRoutes.get(roomType);
  if (!expected) throw new Error(`No authorized cash seat route for room type ${roomType}`);
  if (resolveSeatFunding(candidate) !== resolveSeatFunding(expected))
    throw new Error(`Incompatible default seat funding for room type ${roomType}`);
  for (const rule of [expected, candidate]) {
    if (typeof rule !== "object") continue;
    for (const key of Object.getOwnPropertyNames(rule.byPlayMode)) {
      const mode = Number(key);
      if (resolveSeatFunding(candidate, mode) !== resolveSeatFunding(expected, mode))
        throw new Error(`Incompatible seat funding for room type ${roomType}, play mode ${mode}`);
    }
  }
}

// A room's financial writer is selected by its game at creation. Neither room
// payload fields nor a later release can reclassify chips already at the table.
const funding = Symbol("room seat funding");
type FundedRoom = { readonly [funding]?: SeatFundingMode };

export function bindSeatFunding(table: { roomType: number; playMode?: number }, mode: SeatFundingMode): void {
  if (table.roomType !== 101 && mode !== authorizedSeatFundingMode(table.roomType, table.playMode))
    throw new Error(`Unauthorized seat funding for room type ${table.roomType}, play mode ${table.playMode ?? 0}`);
  if (mode !== "carry-wager" && mode !== "carry-net" && mode !== "wallet")
    throw new Error("Invalid seat funding mode");
  Object.defineProperty(table, funding, { value: mode });
}

export function seatFundingOf(table: object): SeatFundingMode | undefined {
  return Object.hasOwn(table, funding) ? (table as FundedRoom)[funding] : undefined;
}
