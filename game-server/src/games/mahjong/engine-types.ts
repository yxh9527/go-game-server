import type { GameSend } from "../../core/game-types.ts";
import type { FairIO } from "../../core/fair-types.ts";
import type { UserInfo } from "../../core/member.ts";
import type { HuContext, HuResult, MahjongMeld } from "./hand.ts";
import type {
  MahjongRules,
  MahjongTable,
  MahjongPlayer,
  MahjongOption,
  MahjongHuRecord,
  MahjongResult,
  MahjongResultRow,
} from "./entry-types.ts";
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
