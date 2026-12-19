import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { decodeFrame, encodeFrame, MAX_FRAME_BYTES } from "../../../game-server/src/codec";
import { PUSH, SEND } from "../../../game-server/src/messages";
import { object } from "../player-smoke";

export type Row = Record<string, unknown>;
export type Frame = { id: number; body: unknown; at: number; seq: number };
export type Action = { id: number; body?: Row; label: string; preferred?: boolean };
export const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(object) : []);
export const value = (input: unknown) =>
  typeof input === "number" && Number.isSafeInteger(input) ? input : undefined;
export const uidOf = (row: Row) => Number(row.uid ?? row.userId ?? row.playerId);

export class PlayerError extends Error {
  readonly kind;
  readonly msgid;
  readonly serverCode;
  constructor(
    message: string,
    kind: "network" | "timeout" | "rejected" | "protocol" | "accounting" | "blocked",
    msgid?: number,
    serverCode?: number,
  ) {
    super(message);
    this.kind = kind;
    this.msgid = msgid;
    this.serverCode = serverCode;
  }
}

export function socketPlayer(url: URL, origin: string, onMessage: (msg: Frame) => void) {
  const ws = new WebSocket(url, { origin, maxPayload: MAX_FRAME_BYTES, handshakeTimeout: 8000 });
  const queue: Frame[] = [];
  let seq = 0;
  let disconnected: PlayerError | undefined;
  ws.on("error", () => {
    disconnected = new PlayerError("游戏连接失败", "network");
  });
  ws.on("close", (code) => {
    disconnected = new PlayerError("游戏连接已断开", "network", undefined, code);
  });
  ws.on("message", (raw, binary) => {
    if (!binary) return;
    const frame = decodeFrame(raw);
    if (!frame) {
      disconnected = new PlayerError("收到无法解码的游戏消息", "protocol");
      return;
    }
    if ([PUSH.ROOM_PING, PUSH.PING].includes(frame.msgid as never)) return;
    if (frame.msgid === PUSH.USER_LOGIN_KICKOUT)
      disconnected = new PlayerError("账号会话已被替换", "network", frame.msgid);
    const entry = { id: frame.msgid, body: frame.payload, at: Date.now(), seq: ++seq };
    onMessage(entry);
    queue.push(entry);
    if (queue.length > 2048) queue.shift();
  });
  const heartbeat = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.send(encodeFrame(SEND.ROOM_PING), () => {});
  }, 8000);
  heartbeat.unref();

  const cursor = () => seq;
  function send(id: number, body?: Row) {
    if (disconnected) throw disconnected;
    if (ws.readyState !== WebSocket.OPEN) throw new PlayerError("游戏连接未就绪", "network", id);
    ws.send(encodeFrame(id, body), (error) => {
      if (error) disconnected = new PlayerError("游戏消息发送状态不明", "network", id);
    });
  }
  async function wait<T>(read: () => T | undefined, timeout: number, msgid?: number): Promise<T> {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (disconnected) throw disconnected;
      const result = read();
      if (result !== undefined) return result;
      await sleep(30);
    }
    throw new PlayerError("等待服务端消息超时", "timeout", msgid);
  }
  function next(after: number, pick: (msg: Frame) => boolean, timeout: number, msgid?: number) {
    return wait(
      () => {
        if (queue.length && queue[0].seq > after + 1)
          throw new PlayerError("消息队列溢出，停止当前会话", "protocol");
        return queue.find((frame) => frame.seq > after && (frame.id === 9999 || pick(frame)));
      },
      timeout,
      msgid,
    ).then((frame) => {
      if (frame.id === 9999)
        throw new PlayerError(
          "游戏服拒绝操作",
          "rejected",
          9999,
          value(object(frame.body).msgCode),
        );
      return frame;
    });
  }
  async function request(
    id: number,
    body: Row | undefined,
    reply: number,
    filter?: (body: unknown) => boolean,
  ) {
    const after = cursor();
    send(id, body);
    return next(after, (m) => m.id === reply && (!filter || filter(m.body)), 10000, reply);
  }
  async function close() {
    clearInterval(heartbeat);
    if (ws.readyState === WebSocket.CLOSED) return;
    if (ws.readyState === WebSocket.OPEN) ws.close();
    else if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
    await Promise.race([
      new Promise<void>((resolve) => ws.once("close", () => resolve())),
      sleep(500),
    ]);
    if (Number(ws.readyState) !== WebSocket.CLOSED) ws.terminate();
  }
  return {
    cursor,
    buffered: (after: number, pred: (frame: Frame) => boolean) =>
      queue.find((frame) => frame.seq > after && pred(frame)),
    send,
    next,
    request,
    close,
    waitOpen: () => wait(() => (ws.readyState === WebSocket.OPEN ? true : undefined), 8000),
  };
}
export type Wire = ReturnType<typeof socketPlayer>;

export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function pick<T>(items: readonly T[], rng: () => number): T | undefined {
  return items[Math.floor(items.length * rng())];
}
