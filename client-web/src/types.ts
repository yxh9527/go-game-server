import type { Application } from "express";
import type { Logger, ServiceConfig } from "../../shared/types";

// Service
export interface ClientServiceConfig extends ServiceConfig {
  client_web_workers?: unknown;
  client_web_port?: number;
}
export interface ClientAppExports {
  createClientApp(log?: Logger): Application;
}
export type ClientScriptAdapter = (source: string) => string;
export interface ClientShutdownMessage {
  type?: unknown;
}
export interface ClientLanguageModule {
  dir: string;
  config: string | null;
  index: string | null;
}

// Browser response
/** Native browser injection points. Types describe the original callable
 * fields; they do not validate arbitrary Cocos objects or network replies. */
export interface NativeRawSocket {
  url?: string;
  readyState?: number;
  __gogameAuxiliaryOnly?: boolean;
  addEventListener?(event: "close", callback: () => void): unknown;
  removeEventListener?(event: "close", callback: () => void): unknown;
}
export interface NativeRoomSocket {
  ip?: string;
  socketUrl?: string;
  channel?: number;
  _socket?: NativeRawSocket | null;
  __gogamePrimarySocket?: NativeRawSocket | null;
  __gogamePrimaryLoginReady?: boolean;
  __gogameAuxiliaryOnly?: boolean;
  __gogameDeferredLogin?: { raw?: NativeRawSocket | null; done: boolean; cancel(): void };
  getRoomSocketIsOpen?(): boolean;
  send?(message: number, payload?: unknown): unknown;
  sendLogin?(...args: unknown[]): unknown;
  close?(noReconnect: boolean, resetContext: boolean): unknown;
}
export interface NativeSocketSelection {
  _socketIns?: NativeRoomSocket | null;
}
export interface NativeNotifications {
  on?(event: string | number, callback: () => void, target: object): unknown;
  offByTargetName?(event: string | number, target: object): unknown;
}
export interface NativeUnregisterTask {
  socket: NativeRoomSocket;
  raw?: NativeRawSocket | null;
  promise: Promise<number>;
  finish(error?: unknown): void;
}
export interface NativeUnregisterView {
  __gogameUnregister?: NativeUnregisterTask;
}
export interface NativeUnregisterProtocol {
  Request: { MB_UNREG_ROOMS_REQ: number };
  Response: { MB_UNREG_ROOMS_RES: number };
}
export interface NativeExitRoom {
  isMttRoom?: unknown;
  _conf?: { isMtt?: unknown; roomType?: unknown };
  getRoomInfo?(): { roomType?: unknown } | null;
  getMyMemberInfo?(): unknown;
}
export interface NativeTransferConfig extends Record<string, unknown> {
  mttId?: unknown;
}
export interface NativeTransferRoom {
  _conf?: NativeTransferConfig;
  isChangingRoom?: boolean;
}
export interface NativeTransferContext {
  room: NativeTransferRoom;
  sockets: {
    connectRoomSocket(config: NativeTransferConfig, ready: () => void): unknown;
    send(message: number, payload: unknown): unknown;
  };
  events: {
    on(event: number, callback: () => void, target: object): unknown;
    offTarget(target: object): unknown;
  };
  codes: { PUSH: { ROOM_TYPE_RESULT: number }; SEND: { SEND_JOIN_ROOM: number } };
  ui: {
    showLoading(value: boolean): unknown;
    showMoveTips(message: string): unknown;
    closeAllLoading(): unknown;
  };
  globals: { roomId?: number };
  opType: unknown;
}
export interface NativeTransferResponse {
  msgCode?: unknown;
  errMsg?: string;
  data?: Record<string, unknown>;
}

// Player panel
/** Capabilities of the existing native client, not a replacement Cocos runtime. */
export interface NativePanelProfile extends Record<string, unknown> {
  playerId?: unknown;
  name?: unknown;
  imageUrl?: unknown;
  regionCode?: unknown;
  isRobot?: unknown;
  totalHands?: unknown;
  recentRecordCount?: unknown;
  recentRecordScope?: unknown;
}
export type CanonicalPanelProfile<T extends NativePanelProfile> = Omit<
  T,
  "playerId" | "name" | "imageUrl" | "regionCode"
> &
  NativePanelProfile & { playerId: number };
export interface NativePanelIdentity {
  uid?: unknown;
  name?: unknown;
  icon?: unknown;
  regionCode?: unknown;
  userInfo?: NativePanelIdentity | null;
}
export interface NativePanelRoom {
  getSeatByID?(id: number): NativePanelIdentity | null | undefined;
  getRoomInfo?(): { memberList?: NativePanelIdentity[] | null } | null | undefined;
}
export interface NativeAvatarSprite<Frame> {
  spriteFrame: Frame | null;
  isValid?: boolean;
}
export interface NativeAvatarPanel {
  data: NativePanelProfile | null;
  node?: { active?: boolean } | null;
  __avatarRevision?: number;
  __avatarUrl?: unknown;
}
export type NativeAvatarTarget<Frame> = Omit<NativeAvatarSprite<Frame>, "isValid"> & {
  readonly isValid: boolean | null;
  url: unknown;
};
export interface NativePanelLabel {
  node?: object;
  string?: string;
  fontSize?: number;
  lineHeight?: number;
  setKey?(...args: unknown[]): unknown;
  beforI18nStringChangeFunc?(this: NativePanelLabel, text: string): string | undefined;
  __gogameRecordCaption?: boolean;
  __gogameStatCaption?: string;
  __gogameGameTab?: { original?: string; native?: boolean };
}
export interface NativeCaptionNode {
  children?: NativeCaptionNode[];
  getChildByName?(name: string): NativeCaptionNode | null | undefined;
  getComponentsInChildren?(label: unknown): NativePanelLabel[];
}
export interface NativeCaptionPanel {
  data?: NativePanelProfile | null;
  menu_views_0?: NativeCaptionNode | null;
}
export interface NativePanelTabNode {
  getComponentsInChildren?(label: unknown): NativePanelLabel[];
}
export interface NativePanelTab {
  menu_toggle_0?: {
    getComponentInChildren(
      token: unknown,
    ): { toggleItems: { node?: NativePanelTabNode | null }[] } | null;
  } | null;
}
export interface NativePanelStatRow {
  key: string;
  label: string;
  value: string;
}
export type NativePanelRateKey =
  | "winPercent"
  | "joinPercent"
  | "flipManualBetPercent"
  | "tableJoinPercent"
  | "manualBetPercent"
  | "aboveMinimumBetPercent"
  | "manualGrabPercent"
  | "positiveGrabPercent"
  | "doublePercent"
  | "splitPercent"
  | "insuranceBuyPercent"
  | "clientArrangementPercent"
  | "serverArrangementPercent"
  | "extendedArrangementPercent"
  | "clientDiscardPercent"
  | "serverDiscardPercent";
export type NativePanelCountKey =
  | "manualBetHands"
  | "betOpportunityHands"
  | "aboveMinimumBetHands"
  | "manualGrabHands"
  | "positiveGrabHands"
  | "doubleHands"
  | "splitHands"
  | "insuranceBuyHands"
  | "clientArrangementHands"
  | "serverArrangementHands"
  | "extendedArrangementHands"
  | "clientDiscardHands"
  | "serverDiscardHands";
export type NativePanelRows = (
  data: NativePanelProfile | null | undefined,
  roomType: unknown,
) => NativePanelStatRow[] | null;
export type NativeComponentToken<T> = new (...args: never[]) => T;
export interface NativePanelNode {
  name: string;
  active: boolean;
  isValid?: boolean;
  width: number;
  height: number;
  children: NativePanelNode[];
  addChild(node: NativePanelNode): unknown;
  getChildByName(name: string): NativePanelNode | null | undefined;
  addComponent<T>(token: NativeComponentToken<T>): T;
  getComponent<T>(token: NativeComponentToken<T>): T | null;
  setContentSize(width: number, height: number): unknown;
  setPosition(x: number, y: number): unknown;
  setAnchorPoint(x: number, y: number): unknown;
  destroy(): unknown;
}
export interface NativePanelScroll {
  content: NativePanelNode;
  horizontal: boolean;
  vertical: boolean;
  inertia: boolean;
  cancelInnerEvents: boolean;
  stopAutoScroll(): unknown;
  scrollToTop(duration: number): unknown;
}
export interface NativePanelCocos {
  Node: new (name: string) => NativePanelNode;
  Label: NativeComponentToken<NativePanelLabel>;
  Mask: NativeComponentToken<object>;
  ScrollView: NativeComponentToken<NativePanelScroll>;
  Button: NativeComponentToken<{ interactable: boolean }>;
  Layout: NativeComponentToken<{ updateLayout(): unknown }>;
  instantiate(template: NativePanelNode): NativePanelNode;
}
export interface NativePanelStats {
  base: NativePanelNode;
  root: NativePanelNode;
  viewport: NativePanelNode;
  content: NativePanelNode;
  scroll: NativePanelScroll;
  hint: NativePanelNode;
  items: NativePanelNode[];
  original: NativePanelNode;
  originalActive: boolean;
  identity?: string;
  width?: number;
  height?: number;
  count?: number;
}
export interface NativeStatsPanel {
  data?: NativePanelProfile | null;
  menu_views_0?: NativePanelNode | null;
  __gogameNativeStats?: NativePanelStats;
}
