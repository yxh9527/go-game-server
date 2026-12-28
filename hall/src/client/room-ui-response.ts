import { browserFunctionSource } from "../../../shared/browser-function-source";
import { verificationLayoutSource } from "../../../shared/verification-layout";
const menuMethod = "aE['prototype']['onShowBtnsClick']=function(aF,aG){";
const menuGuard =
  "/* GOGAME_ROOM_UI_V1 */aE['prototype']['onShowBtnsClick']=function(aF,aG){if(!cc['app']||!cc['app']['gameRoom']||typeof cc['app']['gameRoom']['getRoomInfo']!=='function'||!cc['app']['gameRoom']['getRoomInfo']()){if(this['btnLayer'])this['btnLayer']['active']=!1;return;}";
const zjhDiagnostic = "console['error']('----------',az)";
import type {
  NativeExitRoom,
  NativeTransferContext,
  NativeTransferResponse,
} from "./types";

export function preventSeatedRoomExit(
  room: NativeExitRoom | null | undefined,
  showTip: (message: string) => unknown,
): boolean {
  if (!room || room.isMttRoom || room._conf?.isMtt) return false;
  const type = Number(room.getRoomInfo?.()?.roomType) || Number(room._conf?.roomType);
  if (![19, 24, 25, 26, 27, 28, 30, 31, 32].includes(type) || !room.getMyMemberInfo?.())
    return false;
  showTip("请先点击“下局站起”，离桌后再退出牌局");
  return true;
}

// Serialized into the response adapter; the original static bundle stays intact.
export async function transferTournamentRoom(
  clubId: unknown,
  roomId: unknown,
  isOb: unknown,
  context: NativeTransferContext,
): Promise<void> {
  const { room, sockets, events, codes, ui, globals, opType } = context;
  if (!room?._conf) throw new Error("当前比赛房间不可用");
  const params = new URLSearchParams(location.search),
    endpoints = (window as unknown as Window & { __GOGAME_ENDPOINTS__: { hall_url: string } })
      .__GOGAME_ENDPOINTS__;
  ui.showLoading(true);
  try {
    const response = await fetch(endpoints.hall_url + "/api/internal/v1/game-room-route", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        userId: Number(params.get("userId")),
        token: params.get("userToken") || params.get("token"),
        mttId: Number(room._conf.mttId || params.get("mttId")),
        roomId: Number(roomId),
        isOb: Boolean(isOb),
      }),
    });
    const result = (await response.json()) as NativeTransferResponse;
    if (!response.ok || result.msgCode !== 200)
      throw new Error(result.errMsg || "比赛换桌暂不可用");
    const conf = { ...room._conf, ...result.data };
    room.isChangingRoom = true;
    globals.roomId = Number(roomId);
    // Register the native join acknowledgment before connecting/sending, so a
    // fast local response cannot leave the transfer promise unresolved.
    await new Promise<void>((resolve, reject) => {
      const target = {};
      let done = false;
      const finish = (error?: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        events.offTarget(target);
        error ? reject(error) : resolve();
      };
      const timer = setTimeout(() => finish(new Error("比赛换桌连接超时")), 15000);
      events.on(codes.PUSH.ROOM_TYPE_RESULT, () => finish(), target);
      try {
        sockets.connectRoomSocket(conf, () =>
          sockets.send(codes.SEND.SEND_JOIN_ROOM, {
            roomId: Number(roomId),
            roomType: 101,
            clubId,
            isOb,
            opType,
            changeRoom: true,
          }),
        );
      } catch (error) {
        finish(error);
      }
    });
    room._conf = conf;
  } catch (error) {
    room.isChangingRoom = false;
    ui.showMoveTips((error as Error).message);
    throw error;
  } finally {
    ui.closeAllLoading();
  }
}

function adaptVerificationGrid(source: string): string {
  const start = source.indexOf("'blockchain_verify_center':[");
  if (start < 0 || source.includes("/* GOGAME_CUT_GRID */")) return source;
  const end = source.indexOf("cc['_RF']['pop']()", start);
  if (end < 0) return source;
  const module = source.slice(start, end);
  const begin = "case 0x1:if(aS['sent'](),this['switchVerifyBtnState']";
  const place = "this['_cards'][aO]['set'](as,ar,aO)";
  const marker = "at&&this['setCutCardTip'](at['cutCardIndex'])";
  if (![begin, place, marker].every((part) => module.includes(part))) return source;
  const clickStart = module.indexOf("['onClickVerify']=function()");
  const clickEnd = module.indexOf("['scrollToCurrentInning']=function()", clickStart);
  if (clickStart < 0 || clickEnd < 0) return source;
  // The original shoe view inserts backs and the stop card in place. Use a
  // private list so opening a proof twice cannot change its length or indices.
  const click = module
    .slice(clickStart, clickEnd)
    .replace(
      begin,
      "case 0x1:/* GOGAME_CUT_GRID */var grid=(" +
        verificationLayoutSource +
        ")(this._info,this.roomType),gridRows=this._info.pokerList.slice();if(aS['sent'](),this['switchVerifyBtnState']",
    )
    .replace(
      "0x1a0-this['_info']['pokerList']",
      "(this.roomType===31?312:416)-this['_info']['pokerList']",
    )
    .replaceAll(
      "this['_info']['pokerList']['splice'](ac,0x0,aj)",
      "ac>=0&&this['_info']['pokerList']['splice'](ac,0x0,aj)",
    )
    // The node index addresses a displayed cell. The 'set' argument stays
    // the original proof index for the per-card verification dialog.
    .replace(place, "this._cards[(aO+grid.offset)%gridRows.length].set(as,ar,aO)")
    .replace(marker, "grid.boundary&&this.setCutCardTip(grid.boundary)")
    .replaceAll("this['_info']['pokerList']", "gridRows")
    .replaceAll("aE['_info']['pokerList']", "gridRows");
  const adapted = (module.slice(0, clickStart) + click + module.slice(clickEnd))
    .replace("aa=this['_cards'][a7+a8]", "aa=this._cards[(a7+a8)%this._info.pokerList.length]")
    .replaceAll("a8=this['_cards'][a7]", "a8=this._cards[a7%this._info.pokerList.length]")
    .replace(
      "var af=ae>=0x0?this['_cards'][ae]:null",
      "var af=ae>=0x0?this._cards.find(c=>c.data===ad[ae]):null",
    )
    .replace(
      "['setDoubleCardTip']=function(a5,a6,a7,a8){",
      "['setDoubleCardTip']=function(a5,a6,a7,a8){" +
        "var wrap=a5.findIndex((c,i)=>i>0&&c.index<a5[i-1].index);" +
        "if(wrap>0){this.setDoubleCardTip(a5.slice(0,wrap),a6,a7,a8);" +
        "return this.setDoubleCardTip(a5.slice(wrap),a6,a7,a8)}",
    );
  return source.slice(0, start) + adapted + source.slice(end);
}

export function adaptRoomUiResponse<T>(source: T): T extends string ? string : T;
export function adaptRoomUiResponse(source: unknown): unknown {
  if (typeof source !== "string") return source;
  let result = adaptVerificationGrid(source);
  // 3459 and the first deal can arrive in one frame. Mark the cut before the
  // deferred animation so onFapai/onFapaiNew cannot schedule a second zero cut.
  result = result.replace(
    "a2['prototype']['onQipaiResult']=function(a3){var a4=this;if(this['isBlackjackRoom']())",
    "a2['prototype']['onQipaiResult']=function(a3){var a4=this;this['isQiepaiFinish']=!0x0;if(this['isBlackjackRoom']())",
  );
  const transfer = "I['mttRoomChangeRoom']=function(J,K,L){";
  if (result.includes(transfer) && !result.includes("GOGAME_MTT_TRANSFER_V2")) {
    result = result.replace(
      transfer,
      transfer +
        "/* GOGAME_MTT_TRANSFER_V2 */if(window.__GOGAME_ENDPOINTS__&&window.__GOGAME_ENDPOINTS__.game_server_directory){AbortAllCancelblePromise(this.inst);z.default.offTarget(this.inst);C.default.closeViewByName('roomListInside');return (" +
        browserFunctionSource(transferTournamentRoom) +
        ")(J,K,L,{room:cc.app.gameRoom,sockets:A.default.instance,events:z.default,codes:B.default,ui:C.default,globals:D.default,opType:y.OpType.MttChangeRoom});}",
    );
  }
  if (result.includes(menuMethod) && !result.includes("GOGAME_ROOM_UI_V1"))
    result = result.replace(menuMethod, menuGuard);
  if (result.includes(zjhDiagnostic))
    result = result.replace(zjhDiagnostic, "console['log']('----------',az)");
  // BairenModule.init logs every ordinary host initialization as an error.
  // Preserve actual failures and only lower this unconditional diagnostic.
  result = result.replace(
    "case 0x0:this['error'](X),this['clearOldGame'](X)",
    "case 0x0:this['log'](X),this['clearOldGame'](X)",
  );
  if (!result.includes("GOGAME_SEATED_EXIT_V1")) {
    const check =
      "/* GOGAME_SEATED_EXIT_V1 */if((" +
      browserFunctionSource(preventSeatedRoomExit) +
      ")(cc['app']['gameRoom'],function(message){__require('GameUtils')['default']['showMoveTips'](message);}))return;";
    result = result.replace(
      "aE['prototype']['onExitRoomClick']=function(){",
      "aE['prototype']['onExitRoomClick']=function(){" + check,
    );
    result = result
      .split("this['mExitBtn']['SetClickCallback'](function(){")
      .join("this['mExitBtn']['SetClickCallback'](function(){" + check);
  }
  return result;
}
