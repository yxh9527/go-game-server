import type { HistoryKind } from "./history-types.ts";

export interface UserCenterPlayer {
  uid?: unknown;
  score?: number;
  isWin?: unknown;
  handPais?: number[];
  showCards?: number[];
  commonPoker?: number[];
  takeIn?: unknown;
  userInfo?: unknown;
}
export interface UserCenterDetail {
  firstGameList?: unknown;
  commonCards?: number[];
  [field: string]: unknown;
}
export interface UserCenterRecord {
  id?: unknown;
  userId?: unknown;
  agentId?: unknown;
  currency?: string;
  gameId?: string;
  roomType: number;
  roomId: number;
  inning: number;
  endedAt: number;
  effectiveBet?: number;
  net: number;
  balance?: number;
  playMode?: number;
  privateRoom?: boolean;
  takeIn?: unknown;
  players?: UserCenterPlayer[];
  detail?: UserCenterDetail;
  room?: {
    createdAt?: number;
    totalTakeIn?: unknown;
    roomResults?: unknown;
    [field: string]: unknown;
  };
  aggregate?: {
    net?: number;
    totalHands?: number;
    startedAt?: number;
    manualBetNum?: number;
    effectiveBet?: number;
  };
}
export interface UserCenterQuery {
  userId: number;
  agentId: number;
  currency: string;
  kind: HistoryKind;
  page: number;
  size: number;
  startTime: number;
  endTime: number;
  roomType?: number;
  roomId?: number;
  inning?: number;
  sortDesc?: boolean;
}
export interface UserCenterLog {
  id?: unknown;
  createTime?: unknown;
  point?: unknown;
  lastPoint?: unknown;
  sourceType?: unknown;
  sourceId?: unknown;
  roomType?: unknown;
  [field: string]: unknown;
}
export interface UserCenterSource {
  records?: UserCenterRecord[];
  logs?: UserCenterLog[];
  total?: number | null;
  totalScore?: number | null;
  paged?: boolean;
  match?: UserCenterMatchRow | null;
  matches?: UserCenterMatchRow[];
}
export interface UserCenterCards {
  ownCards: number[];
  commonCards: number[];
  winCards: number[];
  winScore: number;
}
export interface UserCenterHandRow {
  gameRoomId: number;
  currInning: number;
  currentInningNum: number;
  endTime: number;
  innerEndTime: number;
  ownScore: number;
  effectiveBet?: number;
  firstGameList: unknown;
  roomType: number;
  playMode: number;
  [field: string]: unknown;
}
export interface UserCenterRoomSummary {
  id: number;
  gameRoomId: number;
  roomType: number;
  playMode: number;
  createTime: number;
  endTime: number;
  currentScore: number;
  ownScore: number;
  totalHands: number;
  totalInningNum: number;
  manualBetNum: number;
  walksNum: number;
  totalStream: number;
  totalTakeIn?: unknown;
  gameTime: number;
  roomResults: unknown;
  roomTypeName: string;
  privateRoom: boolean;
  currentActivePoint: number;
}
export interface UserCenterHands {
  infoList: UserCenterHandRow[];
  totalInning: number;
  ownJoinInning: number;
  ownScore: number;
  roomTypeName: string;
  blind: string;
}
export interface UserCenterBattles {
  infoList: (UserCenterRoomSummary | UserCenterHandRow)[];
  totalSize: number;
  totalScore: number;
  ownScore: number;
  pageNum: number;
  privateRoomOpen: boolean;
}
export interface UserCenterLogs {
  count: number;
  pageNum: number;
  logs: UserCenterLog[];
}
export interface UserCenterMatches {
  mttExploitsMsgs: UserCenterMatchRow[];
  totalScore: number;
}
export type UserCenterResult =
  | UserCenterHands
  | UserCenterBattles
  | UserCenterLogs
  | UserCenterHandRow
  | UserCenterRoomSummary
  | UserCenterMatchRow
  | UserCenterMatches
  | null;
export type UserCenterResultFor<K extends HistoryKind> = K extends "hands"
  ? UserCenterHands
  : K extends "round"
    ? UserCenterHandRow | null
    : K extends "funds" | "tickets"
      ? UserCenterLogs
      : K extends "match"
        ? UserCenterMatchRow | null
        : K extends "matches"
          ? UserCenterMatches
          : K extends "room"
            ? UserCenterRoomSummary | null
            : UserCenterBattles;

export interface TournamentPaymentView {
  receipt?: { paidGold?: unknown; paidService?: unknown };
  refund?: { refunded?: unknown };
}
export interface TournamentRegistrationView extends TournamentPaymentView {
  userId?: number;
  name?: unknown;
  avatar?: unknown;
  rank?: number;
  status?: string;
  reentries?: TournamentPaymentView[];
}
export interface TournamentPrizeView {
  status?: string;
  plan: { userId?: unknown; kind?: string; amount: number; currency?: string };
  receipt?: { amount?: unknown; currency?: unknown };
}
export interface TournamentDisplayState {
  registrations?: Record<number, TournamentRegistrationView>;
  prizes?: TournamentPrizeView[];
  invalidated?: { reason?: unknown; at?: unknown };
}
export interface TournamentDisplayRow {
  id?: unknown;
  agent_id?: unknown;
  currency?: string;
  start_time?: unknown;
  end_time?: unknown;
  championship_name?: unknown;
  game_type?: unknown;
  state?: unknown;
  current_player?: unknown;
  init_point?: unknown;
  register_gold?: unknown;
  blind_type?: unknown;
  force_show_card?: unknown;
  increase_bind_time?: unknown;
}
export interface UserCenterMatchRank {
  uid?: number;
  rank: number;
  userName: unknown;
  icon: unknown;
  point: number;
  ticketNum: number;
}
export interface UserCenterMatchRow {
  id: number;
  championshipName: unknown;
  roomType: number;
  gameType: number;
  startDate: number;
  invalidated?: boolean;
  invalidReason?: unknown;
  invalidAt?: unknown;
  status: number;
  myRank: number;
  rewardAmount: number;
  ticketNum: number;
  currentPlayer: number;
  initPoint: number;
  registerGold: number;
  blindType: number;
  forceShowCard: boolean;
  gameTime: number;
  increaseBindTime: number;
  MTTUserRanks: UserCenterMatchRank[];
  myUserRank: UserCenterMatchRank | { uid?: number; userName: unknown; icon: unknown };
  net: number;
}
