import type { RoomConfig, NativeHistoryRequest } from "../../../../shared/types";
import type { GameContext, TableContext, GameSend } from "../../core/game-types";
import type { SeatFundingMember, SeatRoomInfo } from "../../core/seat/types";
import type { SeatCreationState, RoomStatsTable } from "../../core/room/types";
import type { roomRules } from "./config";
import type { HuResult, MahjongMeld, HuContext } from "./hand";
import type { MahjongTransferDetail } from "./scoring";
import type { MahjongGame } from "./MahjongGame";
import type { FairTable, FairIO } from "../../core/fair/types";
import type { UserInfo } from "../../core/room/member";

export type MahjongRules = ReturnType<typeof roomRules>;
export interface MahjongMember extends SeatFundingMember {
  pos: number;
}
export interface MahjongOption {
  type: number;
  card?: number;
  cards?: number[] | number[][];
  huTypes?: number[];
  num?: number;
  huType?: number;
  chiUseCards?: number[];
}
export interface MahjongHuRecord {
  card: number;
  baseType: { fanType: number; fanNum: number };
  additionalTypes: { fanType: number; fanNum: number }[];
  ziMo: boolean;
  posDesc: number;
  dianPaoUid: number;
  totalFan: number;
  score: number;
}
export interface MahjongPlayer {
  uid: number;
  pos: number;
  bot?: boolean;
  member: MahjongMember;
  name?: unknown;
  icon?: unknown;
  openingPoint: number;
  handCards: number[];
  indices: number[];
  groupCards: MahjongGroup[];
  playCards: number[];
  flowers: number;
  huRecord: MahjongHuRecord[];
  details: MahjongTransferDetail[];
  delta: number;
  totalFan: number;
  roots: number;
  redKongs: number;
  ting: boolean;
  queType: number;
  drawCount: number;
  discardCount: number;
  clientDiscard: boolean;
  serverDiscard: boolean;
  passedHu: boolean;
  claimedSmalls: number[];
  actionAt?: number;
  drawn?: number | null;
  exchange?: number[];
  receivedExchange?: number[];
  exchangeSource?: number;
  afterKong?: boolean;
  heavenTing?: boolean;
  tingNotified?: boolean;
  passedTurnActions?: boolean;
  huCard?: number;
  finalHu?: HuResult;
  isHuaZhu?: boolean;
}
export interface MahjongHand {
  rules: MahjongRules;
  behaviorVersion: number;
  deck: number[];
  cutCardIndex?: number;
  index: number;
  tailIndex?: number;
  bankerPos: number;
  birdCards: number[];
  addFanCard: number;
  players: MahjongPlayer[];
  events: MahjongEvent[];
  publicIndices: Set<number>;
  discardCount: number;
  winners: number[];
  offers: Record<string, MahjongOption[]>;
  responses: Record<string, MahjongOption>;
  viewers: Set<number>;
  actorUid: number;
  stage: string;
  time: number;
  deadline: number;
  settled?: boolean;
  lastOut?: { uid: number; card: number };
  pendingKong?: { p: MahjongPlayer; card: number } | null;
  batchOut?: number[] | null;
  gangTail?: { card: number; index: number }[] | null;
  seaPassed?: number[];
  seaUid?: number;
  revealedWinTiles?: number[];
  last5Cards?: number[];
  birds?: number[];
  birdAnchorPos?: number;
  birdPlayers?: { uid: number; hitCount: number; hitCards: number[] }[];
  lastWinUid?: number;
  winSourceUid?: number;
  qiShouHuHitInfoMap?: Record<number, MahjongSmallDetail>;
  midHuHitInfoMap?: Record<number, MahjongSmallDetail>;
  controlTask?: Promise<void> | null;
  /** After late-win lose: bots should take HU when available. */
  forceRobotWinSoon?: boolean;
  seatReserveOutcome?: unknown;
  seatRejectedPrepayOutcome?: unknown;
  lotterySeatBooks?: Map<number, { session?: unknown; member?: unknown }>;
  /**
   * Current 可胡 window child PrePay. 过胡 → VOID；确认胡 → 并入
   * mahjongHuOffersActive 并心跳 renew 到终局，终局再 VOID 释放。
   */
  mahjongHuOffer?: {
    round: object;
    outcome: unknown;
    items: { session: { userId?: number; currency?: string; bot?: boolean }; payout: number }[];
    offerKey: string;
  } | null;
  /** Confirmed-hu child reserves kept until hand settle (renewed, then VOID). */
  mahjongHuOffersActive?: {
    round: object;
    outcome: unknown;
    items: { session: { userId?: number; currency?: string; bot?: boolean }; payout: number }[];
    offerKey: string;
  }[];
}
export interface MahjongResultRow {
  uid: number;
  pos: number;
  point: number;
  score: number;
  handCards: number[];
  name?: unknown;
  icon?: unknown;
  huRecord: MahjongHuRecord[];
  huCard: number | null;
  innerStartPoint: number;
  innerEndPoint: number;
  groupCards: MahjongMeld[];
  take: number;
  flowerFan: number;
  gangFan: number;
  startHuScore: number;
  midHuScore: number;
  startHuFan: number;
  midHuFan: number;
  finalHuFan: number;
  finalHuScore: number;
  totalFan: number;
  xiaZhuData: number;
  finalHuInfo: {
    huTypeCodes: number[];
    huTypeList: { huType: number; fan: number }[];
    huOperateCode: number;
    huOperateDesc: string;
    huTypeDesc: string;
    operationType: number;
  };
  scoreDetailList: MahjongTransferDetail[];
  zhaNiaoCards: number[];
  zhaNiaoPlayers: { uid: number; hitCount: number; hitCards: number[] }[];
}
export interface MahjongResult {
  resultList: MahjongResultRow[];
  leftCardLen: number;
  zhaNiaoCards: number[];
  winUid: number;
  [field: string]: unknown;
}
export interface MahjongTable {
  roomId: number;
  roomType: number;
  cfg: RoomConfig;
  roomRules: MahjongRules;
  members: MahjongMember[];
  observers: { uid: number; bot?: boolean; name?: unknown; icon?: unknown; point?: number }[];
  ante: number;
  carryMin: number;
  playMode: number;
  currentInning: number;
  phase: string;
  startAt: number;
  dealerPos: number;
  agentId?: number;
  hand: MahjongHand | null;
  taxCollected?: number;
  lastMahjongResult?: MahjongResult;
  mahjongHistory?: MahjongHistoryRow[];
  roomState?: number;
  roomFeatures?: RoomStatsTable["roomFeatures"];
  fairCodes?: FairTable["fairCodes"];
  fairPersistence?: FairTable["fairPersistence"];
}
export type MahjongCreatedTable = MahjongTable & SeatCreationState;
export type MahjongGameContext = GameContext<MahjongTable>;
export type MahjongTableContext = TableContext<MahjongTable>;
export interface MahjongMessage extends NativeHistoryRequest {
  cards?: unknown;
  type?: unknown;
  card?: unknown;
  isAuto?: unknown;
  chiUseCards?: unknown;
  [field: string]: unknown;
}
export type MahjongParameters = ReturnType<MahjongGame["params"]>;
export type MahjongConfiguration = {
  roomType: MahjongRules["family"];
  playMode: number;
  minPeople: number;
  maxPeople: number;
  gameRoomConfigId: number;
  roomClassification: number;
  allowCarryOut: boolean;
  hundredSwitch: boolean;
} & Partial<Record<`${MahjongRules["family"]}Params`, MahjongParameters>>;
export type MahjongRoomExtras = {
  carryMin: number;
  disusePoint: number;
  playMode: number;
  roomClassification: number;
  disbandRoom: boolean;
  allowCarryOut: boolean;
  chatHistory: unknown[];
} & Partial<Record<MahjongRules["family"], MahjongParameters>>;
export type MahjongRoomInfo = SeatRoomInfo & MahjongRoomExtras;

export interface MahjongIO extends FairIO {
  send?(socket: unknown, id: number, payload?: unknown): void;
  forEachPlayer?(visit: (session: MahjongSession) => void): void;
}
export interface MahjongSession {
  userId?: number;
  ws?: unknown;
}
export interface MahjongWait {
  card: number;
  cardNum: number;
  FanNum: number;
}
export type MahjongTingMap = Record<number, MahjongWait[]>;
export interface MahjongGroup extends MahjongMeld {
  indices?: number[];
  fromUid?: number;
  playId?: number;
  posUid?: number;
  posDesc?: number;
}
export interface MahjongSmallDetail {
  uid: number;
  showHuCards: number[];
  huInfos: { huTypeCode: number; fan: number }[];
  dices: number[];
  hitPlayers: { uid: number; hitCount: number; hitCards: number[] }[];
  anchorPos: number;
}
export interface MahjongEvent {
  uid: number;
  pos: number;
  type: number;
  card?: number;
  drawCard?: number;
  inningRound: number;
  paiList: number[];
  groupCards: MahjongGroup[];
  time: number;
  huTypes?: number[];
  cards?: number[];
}
export interface MahjongEventData {
  card?: number;
  isHaiDiCard?: boolean;
  isHaiDiKeepSelf?: boolean;
  gangTailCards?: number[];
  gangTailDiscardCards?: number[];
  isFlower?: boolean;
  opTime?: number;
  outCardUid?: number;
  chiUseCards?: number[];
  dianGangUid?: number;
  huRecord?: MahjongHuRecord[];
  score?: number;
  totalFan?: number;
  totalScoreMap?: Record<number, number>;
  huScoreMap?: Record<number, number>;
  curPointMap?: Record<number, number>;
  winHuTypes?: HuResult["types"];
  finalHuInfo?: { huTypeCodes: number[]; huTypeList: HuResult["types"] };
}
export interface MahjongWinContext extends HuContext {
  flowerWin?: boolean;
  winCards?: Record<number, number[]> | null;
}
export interface MahjongRobotContext {
  rules: MahjongRules;
  groups: MahjongGroup[];
  opponents: {
    cards: number[];
    groups: MahjongGroup[];
    queType?: number;
    ting?: boolean;
    passedHu?: boolean;
  }[];
}
/** The projection reads private tiles only after filtering out other bots. */
export interface MahjongRobotPlayerView {
  uid: number;
  bot?: boolean;
  handCards?: number[];
  groupCards?: MahjongGroup[];
  queType?: number;
  ting?: boolean;
  passedHu?: boolean;
}
export interface MahjongRobotTableView {
  hand: { rules: MahjongRules; players: MahjongRobotPlayerView[] } | null;
}
export interface MahjongRobotInput {
  cards: number[];
  options: MahjongOption[];
  family: MahjongRules["family"];
  context?: MahjongRobotContext | null;
  queType?: number;
  ting?: boolean;
  drawn?: number | null;
  waitsByDiscard?: MahjongTingMap;
  publicCards?: number[];
  /** Prefer HU immediately when late-win asked robots to close the hand. */
  forceRobotWinSoon?: boolean;
}
export interface MahjongHistoryRow {
  inning: number;
  time: number;
  viewers: number[];
  rules: MahjongRules;
  bankerPos: number;
  result: MahjongResult;
  events: MahjongEvent[];
  profiles: UserInfo[];
}
export interface MahjongHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  inningNum?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
}
export interface MahjongHistoryPayload {
  gameRoomId: number;
  roomTypeName?: MahjongRules["family"];
  diFen?: number;
  blind?: string;
  totalNum: number;
  beginNum?: number;
  endNum?: number;
  isOfflineData: boolean;
  playBackList: (MahjongResult & {
    gameRoomId: number;
    currentInningNum: number;
    innerEndTime: number;
    bankerPos: number;
    flowerFan: Record<number, number>;
    gangFan: Record<number, number>;
    roundList: MahjongEvent[];
    currentInningJoin: boolean;
    playerList: (MahjongResultRow & {
      userInfo?: UserInfo;
      userName?: unknown;
      userIcon?: string;
      handPais: number[];
      paiList: number[];
      isBanker: boolean;
      isWinner: boolean;
    })[];
  })[];
}
export interface MahjongHistoryDetail {
  exploitsInfoMsgs: {
    gameInningId: string;
    gameRoomUnion: { gameRoomId: number; roomConfig: string };
    inningResults: string;
    inningInfo: string;
    roundList: string;
    memberResults: {
      uid: number;
      pos: number;
      score: number;
      point: number;
      userInfo?: UserInfo;
    }[];
  }[];
}
export interface MahjongHistoryExports {
  record(table: MahjongTable, hand: NonNullable<MahjongTable["hand"]>, result: MahjongResult): void;
  query(
    table: MahjongTable,
    body: MahjongHistoryRequest,
    uid: number | undefined,
  ): MahjongHistoryPayload;
  historyDetail(
    table: MahjongTable,
    inning: number,
    uid: number | undefined,
  ): MahjongHistoryDetail | null;
}
export type MahjongPrivateSend = (uid: number | undefined, send: GameSend) => void;
