export const ERROR = Object.freeze({
  INVALID: 99400,
  BALANCE: 99048,
  DEBIT: 99079,
  STORAGE: 100085,
});
export function publicTicket(ticket: { serialFull: string; faceValue: number; kind: string }) {
  return {
    serialFull: ticket.serialFull,
    faceValue: ticket.faceValue,
    gglKind: ticket.kind.toUpperCase(),
  };
}
