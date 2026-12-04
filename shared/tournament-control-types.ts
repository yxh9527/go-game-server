export interface TournamentControlBody {
  content?: unknown;
  signature?: unknown;
}
export interface TournamentControlDocument {
  at?: unknown;
  nonce?: unknown;
  payload?: unknown;
}
export interface TournamentControlResponse {
  code?: unknown;
  error?: unknown;
  reason?: unknown;
  data?: unknown;
}
export interface SignedTournamentControl {
  type: "tournament-control";
  content: string;
  signature: string;
}
