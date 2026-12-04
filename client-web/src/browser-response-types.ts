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
