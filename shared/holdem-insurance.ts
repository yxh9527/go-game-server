// The settlement, room replay and player center use different names for
// the same amounts. Keep integer chips and the sign of a missed purchase.
export function holdemInsurance(value: unknown) {
  const row = value as Record<string, unknown> | null | undefined;
  const insuranceBet = Number(row?.insuranceBet ?? row?.totalInsuranceAmount) || 0;
  const insuranceProfit = Number(row?.insuranceProfit ?? row?.winInsuranceScore ?? row?.winInsurance) || 0;
  return {
    insuranceBet,
    insuranceProfit,
    totalInsuranceAmount: insuranceBet,
    winInsuranceScore: insuranceProfit,
    winInsurance: insuranceProfit,
  };
}

export function totalPremium(players: readonly unknown[]): number {
  return players.reduce<number>((total, player) => total + holdemInsurance(player).insuranceBet, 0);
}
