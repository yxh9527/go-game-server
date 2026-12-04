import { browserFunctionSource } from "../../shared/browser-function-source";
import type {
  NativeRoomSocket,
  NativeSocketSelection,
  NativeNotifications,
  NativeUnregisterView,
  NativeUnregisterProtocol,
} from "./browser-response-types";

export function unavailableCleanupSocket(rawError: unknown): boolean {
  const error = rawError as { message?: unknown } | null | undefined;
  const message = String((error && error.message) || error);
  return (
    message.includes("当前没有hundredDomain百人服地址") || message.includes("当前无可用房间服")
  );
}

// Native getUrlDomain() drops the path. The same authority can now host the
// ordinary socket at / and this agent's hundred socket at /hundred.
// Select by the complete configured endpoint, without falling back to another
// instance's main socket or retaining a cached socket after a route change.
export function selectHundredRoomSocket<T extends NativeRoomSocket>(
  helper: NativeSocketSelection,
  connection: { hundredDomain?: unknown } | null | undefined,
  sockets: readonly (T | null | undefined)[],
  canKiwi: boolean,
): T {
  if (canKiwi) {
    const socket = [...sockets].reverse().find((item) => item?.ip);
    if (!socket) throw new Error("当前无可用房间服");
    helper._socketIns = socket;
    return socket;
  }
  const configured = connection?.hundredDomain;
  if (!configured) throw new Error("当前没有hundredDomain百人服地址, 无法连接百人服");
  function endpoint(value: unknown, protocol: string): string | null {
    if (typeof value !== "string" || !value.trim()) return null;
    try {
      const url = new URL(
        /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : protocol + "//" + value.trim(),
      );
      if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password) return null;
      // Explicit ports distinguish instances; equivalent default ports and a
      // terminal slash normalize through URL. Other paths remain distinct.
      return (
        url.hostname +
        ":" +
        (url.port || (url.protocol === "wss:" ? "443" : "80")) +
        (url.pathname.replace(/\/+$/, "") || "/")
      );
    } catch {
      return null;
    }
  }
  const targets = String(configured)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const selected = sockets.find((socket) => {
    if (!socket) return false;
    const raw = socket._socket;
    const current = socket.socketUrl || raw?.url;
    // During startup native loaded() only needs the reconnect event source;
    // ip is the actual parsed target, not a request to send before login.
    const value = current || socket.ip;
    const protocol = /^ws:\/\//i.test(value || "") ? "ws:" : "wss:";
    const key = endpoint(value, protocol);
    return key && targets.some((target) => endpoint(target, protocol) === key);
  });
  if (!selected) {
    helper._socketIns = null;
    throw new Error("当前无可用房间服");
  }
  helper._socketIns = selected;
  return selected as T;
}

export function prepareSocketLogin(
  socket: NativeRoomSocket,
  args: unknown[],
  primary: NativeRoomSocket | null | undefined,
  standaloneHundred: boolean,
  notify: NativeNotifications,
): boolean {
  if (socket.channel !== 2) {
    if (socket.__gogamePrimarySocket !== socket._socket) {
      socket.__gogamePrimarySocket = socket._socket;
      socket.__gogamePrimaryLoginReady = false;
    }
    return false;
  }
  const raw = socket._socket,
    primaryRaw = primary?._socket;
  const hasPrimary = !!primaryRaw && [0, 1].includes(primaryRaw.readyState!);
  if (raw && raw.__gogameAuxiliaryOnly === undefined)
    raw.__gogameAuxiliaryOnly = hasPrimary || !standaloneHundred;
  socket.__gogameAuxiliaryOnly = raw?.__gogameAuxiliaryOnly ?? (hasPrimary || !standaloneHundred);
  if (!hasPrimary || primary!.__gogamePrimaryLoginReady) return false;
  if (socket.__gogameDeferredLogin?.raw === raw) return true;
  socket.__gogameDeferredLogin?.cancel();
  const event = "gogame:primary-login-ready";
  const pending = {
    raw,
    done: false,
    cancel() {
      if (this.done) return;
      this.done = true;
      raw?.removeEventListener?.("close", closed);
      if (socket.__gogameDeferredLogin === this) delete socket.__gogameDeferredLogin;
      Promise.resolve().then(() => {
        notify.offByTargetName!(event, pending);
        notify.offByTargetName!("gogame:primary-login-ended", pending);
      });
    },
  };
  function closed() {
    pending.cancel();
  }
  socket.__gogameDeferredLogin = pending;
  notify.on!(
    event,
    () => {
      if (pending.done) return;
      if (socket._socket !== raw) {
        pending.cancel();
        return;
      }
      if (!primary!.__gogamePrimaryLoginReady) return;
      pending.cancel();
      socket.sendLogin!.apply(socket, args);
    },
    pending,
  );
  notify.on!(
    "gogame:primary-login-ended",
    () => {
      pending.cancel();
      socket.close!(true, true);
    },
    pending,
  );
  raw?.addEventListener?.("close", closed);
  return true;
}

// Unregister is a teardown operation. Once its original connection is gone,
// there is no subscription on that connection left to acknowledge. Capture
// it once so an in-flight request stays on its original connection.
export function unregisterHundredRooms<T extends object>(
  viewModel: T & NativeUnregisterView,
  notify: NativeNotifications,
  protocol: NativeUnregisterProtocol,
  transport: { roomSocket?: NativeRoomSocket | null },
  isUnavailable: (error: unknown) => boolean,
): Promise<number> {
  const response = protocol.Response.MB_UNREG_ROOMS_RES;
  let socket: NativeRoomSocket | null | undefined;
  try {
    socket = transport.roomSocket;
  } catch (error) {
    if (!isUnavailable(error)) return Promise.reject(error);
    viewModel.__gogameUnregister?.finish();
    notify.offByTargetName!(response, viewModel);
    return Promise.resolve(0);
  }
  const raw = socket && socket._socket,
    previous = viewModel.__gogameUnregister;
  if (previous && previous.socket === socket && previous.raw === raw) return previous.promise;
  previous?.finish();
  notify.offByTargetName!(response, viewModel);
  if (
    !socket ||
    (typeof socket.getRoomSocketIsOpen === "function" && !socket.getRoomSocketIsOpen()) ||
    (raw && typeof raw.readyState === "number" && raw.readyState !== 1)
  )
    return Promise.resolve(0);
  let resolve!: (value: number) => void,
    reject!: (error: unknown) => void,
    done = false;
  const promise = new Promise<number>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const task = {
    socket,
    raw,
    promise,
    finish(error?: unknown) {
      if (done) return;
      done = true;
      raw?.removeEventListener?.("close", closed);
      // Native emit iterates a live listener array. Remove our listener after
      // dispatch so parallel cleanup acknowledgements are not skipped.
      Promise.resolve().then(() => notify.offByTargetName!(response, task));
      if (viewModel.__gogameUnregister === task) {
        delete viewModel.__gogameUnregister;
      }
      error ? reject(error) : resolve(0);
    },
  };
  function closed() {
    task.finish();
  }
  viewModel.__gogameUnregister = task;
  try {
    // Listen first: a synchronous acknowledgement must not be missed.
    // NotificationCenter ignores a Component whose node was destroyed.
    // The request object remains valid even when the departing view does not.
    notify.on!(response, () => task.finish(), task);
    raw?.addEventListener?.("close", closed);
    if (!done) socket.send!(protocol.Request.MB_UNREG_ROOMS_REQ);
  } catch (error) {
    task.finish(isUnavailable(error) ? undefined : error);
  }
  return promise;
}

export function adaptHundredCleanupResponse(source: string): string {
  for (const owner of ["N", "P"]) {
    const marker = "Object['defineProperty'](" + owner + ",'roomSocket',{'get':";
    const start = source.indexOf(marker);
    if (start < 0) continue;
    const body = start + marker.length,
      end = source.indexOf(",'enumerable':", body);
    if (end < 0 || source.slice(body, end).includes("GOGAME_HUNDRED_SOCKET_V1")) continue;
    source =
      source.slice(0, body) +
      "function(){/* GOGAME_HUNDRED_SOCKET_V1 */return (" +
      browserFunctionSource(selectHundredRoomSocket) +
      ")(this,E['default']['instance']['connectRoomData'],[C['default']['ins'],D['default']['ins']],G['default']['canKiwi']);}" +
      source.slice(end);
  }
  if (!source.includes("GOGAME_AUXILIARY_LOGIN_V2")) {
    source = source.replace(
      "Z['prototype']['sendLogin']=function(a0,a1){",
      "Z['prototype']['sendLogin']=function(a0,a1){/* GOGAME_AUXILIARY_LOGIN_V2 */if((" +
        browserFunctionSource(prepareSocketLogin) +
        ")(this,Array['prototype']['slice']['call'](arguments),this['channel']===2?__require('RoomSocket')['default']['ins']:null,W['default']['isInBairenQpGame'],K['default']))return;",
    );
    source = source.replace(
      "ac['plat']=ad,ac['abFlag']=0x2",
      "ac['auxiliaryOnly']=!!this['__gogameAuxiliaryOnly'],ac['plat']=ad,ac['abFlag']=0x2",
    );
    source = source.replace(
      "Z['prototype']['onMessageBack2']=function(a0,a1){",
      "Z['prototype']['onMessageBack2']=function(a0,a1){if(this['channel']===1&&a0===1205){this['__gogamePrimaryLoginReady']=!!(a1&&a1['opType']>=0);K['default']['emit'](this['__gogamePrimaryLoginReady']?'gogame:primary-login-ready':'gogame:primary-login-ended');}",
    );
    source = source.replace(
      "Z['prototype']['close']=function(a0,a1){",
      "Z['prototype']['close']=function(a0,a1){this['__gogamePrimaryLoginReady']=false;this['__gogamePrimarySocket']=null;if(this['channel']===1)K['default']['emit']('gogame:primary-login-ended');if(this['__gogameDeferredLogin'])this['__gogameDeferredLogin']['cancel']();",
    );
  }
  source = source.replace(
    "D['prototype']['commandExit']=function(){this['model']['exitRequest']();}",
    "D['prototype']['commandExit']=function(){var model=this['model'];if(model)model['exitRequest']();}",
  );
  const auxiliaryStart = source.indexOf("'RoomSocket2':[");
  if (auxiliaryStart >= 0) {
    const auxiliaryEnd = source.indexOf("'RoomSocketBase':[", auxiliaryStart);
    if (auxiliaryEnd > auxiliaryStart) {
      let module = source
        .slice(auxiliaryStart, auxiliaryEnd)
        .replace(
          "l['prototype']['onMessageBack2']=function(m,p){h['default']['isInBairenQpGame']?",
          "l['prototype']['onMessageBack2']=function(m,p){(m===6225||h['default']['isInBairenQpGame'])?",
        );
      if (!module.includes("GOGAME_AUXILIARY_CLOSE_V1"))
        module = module.replace(
          "l['prototype']['onMessageBack2']=function(m,p){",
          "l['prototype']['onMessageBack2']=function(m,p){/* GOGAME_AUXILIARY_CLOSE_V1 */if(m===1203&&p&&p['reason']==='primary-closed'&&p['auxiliary']===true){this['close'](true,true);return;}",
        );
      source = source.slice(0, auxiliaryStart) + module + source.slice(auxiliaryEnd);
    }
  }
  const start = source.indexOf("K['prototype']['sendUnregRoomsReq']=");
  if (start < 0) return source;
  const end = source.indexOf(",K['prototype']['sendRoomBetReq']=", start);
  if (end < start || source.slice(start, end).includes("GOGAME_HUNDRED_CLEANUP_V1")) return source;
  const replacement =
    "K['prototype']['sendUnregRoomsReq']=function(){/* GOGAME_HUNDRED_CLEANUP_V1 */return (" +
    browserFunctionSource(unregisterHundredRooms) +
    ")(this,C['default'],E['BRMBDef'],F['default'],(" +
    browserFunctionSource(unavailableCleanupSocket) +
    "));}";
  return source.slice(0, start) + replacement + source.slice(end);
}
