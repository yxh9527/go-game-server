/** Proof state belongs to the resident table, including queued deliveries. */
export interface FairPlayer {
  uid?: number;
  pos?: number;
}
export interface FairPokerInfo {
  index: number;
  position: number;
  action: string;
  currentInning: number;
  gameRoomId?: number;
  flop: boolean;
  turn: boolean;
  river: boolean;
  cutCardIndex?: number;
  cutPos?: number;
  playerId?: number;
  seatPos?: number;
}
export interface FairDealtCard {
  playerId: number;
  seatPos: number;
}
export interface FairPokerCard {
  pokerInfo: string;
  secretKey: string;
  encryptedStr: string;
  ownerUid?: number;
  deckIndex: number;
}
export interface FairProof {
  gameRoomId: number;
  roomType: number;
  currentInning: number;
  createdAt: number;
  finishedAt: number;
  holeCount: number;
  playerIds: number[];
  viewers: Set<number>;
  revealed: Set<number>;
  revealedCards?: Set<number>;
  boardCount: number;
  pokerList: FairPokerCard[];
  notarizationCode: string;
  cutCardIndex?: number;
  cutPos?: number;
  dealtCards?: Record<number, FairDealtCard>;
  proofId?: string;
  agentId?: number;
  gameId?: string;
  version?: number;
}
export type StoredFairProof = Omit<FairProof, "viewers" | "revealed" | "revealedCards"> & {
  viewers?: number[];
  revealed?: number[];
  revealedCards?: number[];
};
export interface FairPersistence {
  pending: Map<number, FairProof>;
  openingInning?: number;
  messages: (() => void)[];
  bytes: number;
  task: Promise<void> | null;
  write?: (record: StoredFairProof) => unknown;
  retryAt?: number;
  failures?: number;
  lastError?: string;
  blockedAt?: number;
}
export interface FairTable {
  inning?: number;
  phaseEndsAt?: number;
  roomId?: number;
  roomType?: number;
  gameId?: string;
  agentId?: number;
  currentInning?: number;
  createdAt?: number;
  userCenterCreatedAt?: number;
  observers?: FairPlayer[];
  cutCardIndex?: number;
  hand?: { deck?: number[]; cutCardIndex?: number; board?: number[]; deadline?: number; aofNextAt?: number } | null;
  fairCodes?: Map<number, FairProof>;
  fairPersistence?: FairPersistence;
}
export interface FairIO {
  env?: string;
  broadcast(messageId: number, payload?: unknown): void;
  wallet?: unknown;
  writeFairProof?: (record: StoredFairProof) => unknown;
}
export interface FairHandOptions {
  cutPos?: number;
  /**
   * Allow replacing a local unfinished record that has not entered pending/storage.
   * Same proofId commitment swaps after pending/write are refused.
   */
  replace?: boolean;
  /**
   * When false, keep the record in the local fairCodes map only — no notify and
   * no data-center flush. Used so fairCodeDetail can answer before final commit.
   */
  persist?: boolean;
  shoe?: {
    cards: readonly number[];
    actions: Readonly<Record<number, string>>;
    viewers: readonly number[];
  };
}
export interface FairResult {
  uid?: number;
  showCards?: readonly number[];
  publicDeckIndices?: readonly number[];
}
export interface FairSocket {
  close?(code: number, reason: string): void;
}
