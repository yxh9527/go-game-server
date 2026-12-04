import type { RoomConfig } from "../../../../shared/types.ts";
import type { GameContext, TableContext, GameSend } from "../../core/game-types.ts";
import type { SeatFundingMember } from "../../core/seat-funding-types.ts";
import type { SeatCreationState } from "../../core/room-types.ts";
import type { SeatRoomInfo } from "../../core/seat-protocol-types.ts";
import type { roomRules } from "./config.ts";
import type { HuResult, MahjongMeld } from "./hand.ts";
import type { MahjongTransferDetail } from "./scoring.ts";
import type { MahjongGame } from "./MahjongGame.ts";
import type { NativeHistoryRequest } from "../../../../shared/native-history-types.ts";
import type {
  MahjongGroup,
  MahjongEvent,
  MahjongSmallDetail,
  MahjongHistoryRow,
} from "./engine-types.ts";
import type { RoomStatsTable } from "../../core/room-types.ts";
import type { FairTable } from "../../core/fair-types.ts";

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
