// Resolve a batch of claims against opening balances, with proportional caps.
// Multiple winners share a short payer fairly; packet/response order is inert.
export interface MahjongTransferDetail {
  category: number;
  categoryName: string;
  score: number;
  otherUid: number;
}
export interface MahjongTransferPlayer {
  uid: number;
  pos: number;
  openingPoint: number;
  delta: number;
  member: { point: number; totalBet?: number };
  details: MahjongTransferDetail[];
}
export interface MahjongClaim {
  from: MahjongTransferPlayer;
  to: MahjongTransferPlayer;
  amount: number;
}
function allocate(rows: MahjongClaim[], limit: number): void {
  const total = rows.reduce((n, row) => n + row.amount, 0);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(limit) || limit < 0)
    throw new Error("Invalid mahjong transfer budget");
  if (total <= limit) return;
  const parts = rows.map((row) => ({ row, exact: (row.amount * limit) / total }));
  let remainder = limit;
  for (const part of parts) {
    part.row.amount = Math.floor(part.exact);
    remainder -= part.row.amount;
  }
  parts.sort(
    (a, b) =>
      (b.exact % 1) - (a.exact % 1) ||
      a.row.to.pos - b.row.to.pos ||
      a.row.from.pos - b.row.from.pos,
  );
  for (let i = 0; i < remainder; i++) parts[i].row.amount++;
}
export function transfer<T extends MahjongClaim>(
  claims: readonly T[],
  category = 5,
  categoryName = "胡分",
): T[] {
  if (
    claims.some(
      (c) =>
        !Number.isSafeInteger(c.amount) ||
        c.amount < 0 ||
        !Number.isSafeInteger(c.from?.member?.point) ||
        c.from.member.point < 0 ||
        !Number.isSafeInteger(c.to?.member?.point) ||
        c.to.member.point < 0 ||
        !Number.isSafeInteger(c.to.openingPoint) ||
        c.to.openingPoint < 0,
    )
  ) {
    throw new Error("Invalid mahjong transfer amount");
  }
  const rows = claims.map((c) => ({ ...c }));
  const winners = [...new Set(rows.map((c) => c.to))];
  for (const to of winners)
    allocate(
      rows.filter((c) => c.to === to),
      Math.min(to.openingPoint, to.member.point),
    );
  for (const from of new Set(rows.map((c) => c.from)))
    allocate(
      rows.filter((c) => c.from === from),
      from.member.point,
    );
  for (const { from, to, amount } of rows) {
    from.member.point -= amount;
    to.member.point += amount;
    from.delta -= amount;
    to.delta += amount;
    from.member.totalBet = (from.member.totalBet || 0) + amount;
    from.details.push({ category, categoryName, score: -amount, otherUid: to.uid });
    to.details.push({ category, categoryName, score: amount, otherUid: from.uid });
  }
  return rows;
}
