import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

type LogServerStreamOptions = {
  /** 日志服务地址，例如 ws://127.0.0.1:9703。 */
  url: string;
  /** 本进程身份，作为连接参数上报，服务端据此区分日志来源。 */
  service?: string;
  /** Optional service instance identity (PIDs alone are not unique across containers). */
  instanceId?: string;
  /** 每进程断线积压默认最多 100000 条、合计 100 MiB；任一超限就丢弃最旧记录。 */
  maxPendingEntries?: number;
  /** Skip the stderr fallback if the caller already mirrored every message to its console. */
  mirrorUnsentToStderr?: boolean;
  /** 重连间隔，默认 1 秒。 */
  reconnectIntervalMs?: number;
  /** 关闭前等待发送完成的时长，默认 1 秒。 */
  flushTimeoutMs?: number;
};

const defaultMaxPendingEntries = 100_000;
const maxPendingBytes = 100 * 1024 * 1024;
/** One complete serialized record must fit both the producer queue and the collector frame. */
export const maxLogRecordBytes = 8 * 1024 * 1024;
const defaultReconnectIntervalMs = 1000;
const defaultFlushTimeoutMs = 1000;
/** 已交给 WebSocket 但还没发出去的字节水位，超过就暂停灌数据。 */
const sendWatermarkBytes = maxLogRecordBytes;

/**
 * 把日志分片发往日志服务的 Writable。
 * 发送失败不影响业务写入：未发送内容先按条数缓冲，断线自动重连，关闭前仍发不出去的内容落到 stderr。
 */
export class LogServerStream extends Writable {
  private readonly url: string;
  private readonly service: string;
  private readonly instanceId?: string;
  private readonly mirrorUnsentToStderr: boolean;
  private readonly maxPendingEntries: number;
  private readonly reconnectIntervalMs: number;
  private readonly flushTimeoutMs: number;
  private socket: WebSocket | null = null;
  private readonly pending: (Buffer | undefined)[] = [];
  private pendingHead = 0;
  private pendingBytes = 0;
  private droppedEntries = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private isClosing = false;
  /** 关闭流程已结束，之后不再发起任何连接。 */
  private isShutdown = false;

  constructor(options: LogServerStreamOptions) {
    super();
    /** pid 始终上报；即使调用方没传 service，服务端也能区分连接来自哪个进程。 */
    const separator = options.url.includes("?") ? "&" : "?";
    const serviceQuery = options.service
      ? `&service=${encodeURIComponent(options.service)}`
      : "";
    const instanceQuery = options.instanceId ? `&instanceId=${encodeURIComponent(options.instanceId)}` : "";
    this.url = `${options.url}${separator}pid=${process.pid}${serviceQuery}${instanceQuery}`;
    this.service = options.service ?? "logServerStream";
    this.instanceId = options.instanceId;
    this.mirrorUnsentToStderr = options.mirrorUnsentToStderr ?? true;
    this.maxPendingEntries =
      options.maxPendingEntries ?? defaultMaxPendingEntries;
    this.reconnectIntervalMs =
      options.reconnectIntervalMs ?? defaultReconnectIntervalMs;
    this.flushTimeoutMs = options.flushTimeoutMs ?? defaultFlushTimeoutMs;
    this.connect();
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    if (chunk.byteLength > maxLogRecordBytes) {
      this.droppedEntries += 1;
      this.flushPending();
    } else if (chunk.length > 0) {
      this.pending.push(chunk);
      this.pendingBytes += chunk.byteLength;
      while (this.pending.length - this.pendingHead > this.maxPendingEntries || this.pendingBytes > maxPendingBytes) {
        this.removeFirst();
        this.droppedEntries += 1;
      }
      this.flushPending();
    }
    callback();
  }

  /** Release evicted buffers immediately; compact at most once per half-array consumed. */
  private removeFirst(): void {
    this.pendingBytes -= this.pending[this.pendingHead]!.byteLength;
    this.pending[this.pendingHead++] = undefined;
    if (this.pendingHead === this.pending.length) {
      this.pending.length = 0;
      this.pendingHead = 0;
    } else if (this.pendingHead >= 1024 && this.pendingHead * 2 >= this.pending.length) {
      this.pending.copyWithin(0, this.pendingHead);
      this.pending.length -= this.pendingHead;
      this.pendingHead = 0;
    }
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.isClosing = true;
    this.clearTimers();
    void this.flushBeforeClose().then(
      () => callback(),
      (error: unknown) =>
        callback(error instanceof Error ? error : new Error(String(error))),
    );
  }

  override _destroy(
    error: Error | null,
    callback: (error?: Error | null) => void,
  ): void {
    this.isClosing = true;
    this.isShutdown = true;
    this.clearTimers();
    this.socket?.terminate();
    this.socket = null;
    callback(error);
  }

  /** Failed handshakes must reconnect on error as well as close; Node may omit close. */
  private connect(): void {
    if (this.isShutdown || this.socket) {
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url, { handshakeTimeout: 10_000 });
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;
    socket.onopen = () => {
      this.flushPending();
    };
    socket.onclose = socket.onerror = () => this.handleSocketFailure(socket);
  }

  private handleSocketFailure(socket: WebSocket): void {
    if (this.socket !== socket) {
      return;
    }
    this.socket = null;
    socket.terminate();
    this.scheduleReconnect();
  }

  private flushPending(): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    while (this.droppedEntries || this.pending.length) {
      try {
        const entry = this.droppedEntries ? `${JSON.stringify({
          level: 40,
          time: Date.now(),
          service: this.service,
          instanceId: this.instanceId,
          pid: process.pid,
          severity: "warn",
          msg: `dropped ${this.droppedEntries} log entries while log server was unreachable`,
        })}\n` : this.pending[this.pendingHead]!;
        if (socket.bufferedAmount + Buffer.byteLength(entry) > sendWatermarkBytes) {
          this.scheduleFlush();
          return;
        }
        socket.send(entry);
        if (this.droppedEntries) this.droppedEntries = 0;
        else this.removeFirst();
      } catch {
        this.handleSocketFailure(socket);
        return;
      }
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.isClosing) {
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushPending();
    }, 50);
    this.flushTimer.unref();
  }

  private scheduleReconnect(): void {
    if (this.isClosing || this.reconnectTimer) {
      return;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectIntervalMs);
    this.reconnectTimer.unref();
  }

  /**
   * 把缓冲发完并等 WebSocket 真正写出。
   * 进程要停掉日志服务或直接退出前调用它，否则最后几条日志只留在内存里。
   */
  async flush(timeoutMs = this.flushTimeoutMs): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let nextAttempt = 0;
    while ((this.pending.length || this.droppedEntries) && Date.now() < deadline) {
      this.flushPending();
      if (!this.pending.length && !this.droppedEntries) {
        break;
      }
      /** 排空时不再等重连定时器，直接再连一次，尽量把积压的日志送出去。 */
      if (!this.socket && Date.now() >= nextAttempt) {
        nextAttempt = Date.now() + this.reconnectIntervalMs;
        this.connect();
      }
      await delay(20);
    }

    /** 已经在 WebSocket 内部的字节也要等它发出去。 */
    const socket = this.socket;
    while (
      socket &&
      socket.bufferedAmount > 0 &&
      Date.now() < deadline
    ) {
      await delay(10);
    }
  }

  /** Use a single deadline for draining records and completing the close handshake. */
  private async flushBeforeClose(): Promise<void> {
    const deadline = Date.now() + this.flushTimeoutMs;
    await this.flush();
    if (this.mirrorUnsentToStderr) {
      for (let i = this.pendingHead; i < this.pending.length; i++) process.stderr.write(this.pending[i]!);
    }
    this.pending.length = 0;
    this.pendingHead = 0;
    this.pendingBytes = 0;

    const socket = this.socket;
    this.socket = null;
    this.isShutdown = true;
    if (!socket) return;
    if (socket.readyState !== WebSocket.OPEN || Date.now() >= deadline) {
      socket.terminate();
      return;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    const timeout = setTimeout(() => {
      socket.terminate();
      resolve();
    }, deadline - Date.now());
    socket.once("close", () => resolve());
    socket.close();
    await promise;
    clearTimeout(timeout);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}
