import uws from "uWebSockets.js";
import type { WebSocket } from "uWebSockets.js";
import type { GameSocket, GameRegistry } from "../../shared/types";
import { MAX_FRAME_BYTES } from "./codec";

type NativeSocket = WebSocket<unknown>;

class Peer implements GameSocket {
  #native: NativeSocket | null;
  #nextProbe = 0;
  #unanswered = 0;

  received() {
    this.#unanswered = 0;
  }

  checkSeat(active: boolean, now: number) {
    if (!active) {
      this.#nextProbe = this.#unanswered = 0;
      return;
    }
    if (!this.#native || now < this.#nextProbe) return;
    // Count actual probes, not elapsed ticks. A stalled event loop must
    // never turn a single delayed pong into a cascade of disconnects.
    this.#nextProbe = now + 2000;
    if (this.#unanswered >= 3) {
      this.#native.close();
      return;
    }
    this.#unanswered++;
    this.#native.ping();
  }

  constructor(native: NativeSocket) {
    this.#native = native;
  }

  get readyState() {
    return this.#native ? 1 : 3;
  }

  send(data: string | Buffer | ArrayBuffer) {
    this.#native?.send(data, typeof data !== "string");
  }

  close(code?: number, reason?: string) {
    this.#native?.end(code, reason);
  }

  detach() {
    this.#native = null;
  }
}

export function listenGameWebSockets(
  host: string,
  port: number,
  handlers: { onMessage(socket: GameSocket, data: Buffer): void; onClose(socket: GameSocket): void },
): { port: number; close(): void; checkSeats?(registry: GameRegistry, now?: number): void } {
  const peers = new WeakMap<NativeSocket, Peer>();
  const app = uws.App().ws<unknown>("/*", {
    maxPayloadLength: MAX_FRAME_BYTES,
    // Do not drop individual game frames and leave a slow client out of sync.
    maxBackpressure: 4 * MAX_FRAME_BYTES,
    closeOnBackpressureLimit: true,
    idleTimeout: 0,
    open(ws) {
      peers.set(ws, new Peer(ws));
    },
    message(ws, data) {
      // The dispatcher queues work past this callback, when uWS detaches data.
      const peer = peers.get(ws)!;
      peer.received();
      handlers.onMessage(peer, Buffer.copyBytesFrom(new Uint8Array(data)));
    },
    pong(ws) {
      peers.get(ws)?.received();
    },
    close(ws) {
      const peer = peers.get(ws)!;
      peer.detach();
      handlers.onClose(peer);
    },
  });
  let boundPort = -1;
  // The app belongs to exactly one game-server process; never share a port.
  app.listen(host, port, 1, (listener) => {
    if (listener) boundPort = uws.us_socket_local_port(listener);
  });
  if (boundPort < 0) throw new Error(`Cannot listen on ws://${host}:${port}`);
  return {
    port: boundPort,
    close: () => app.close(),
    checkSeats(registry, now = Date.now()) {
      for (const [peer, session] of registry.sessions) {
        if (!(peer instanceof Peer)) continue;
        const table = session.inRoom && session.roomId && session.loginRole !== "hundred"
          ? registry.getTable(session.roomId, session.agentId, session.gameId)
          : null;
        peer.checkSeat(Boolean(table?.kind === "normal" &&
          table.members?.some((m) => m.uid === session.userId && !m.bot)), now);
      }
    },
  };
}
