import uws from "uWebSockets.js";
import type { WebSocket } from "uWebSockets.js";
import type { GameSocket } from "../../shared/types.ts";
import { MAX_FRAME_BYTES } from "./codec.ts";

type NativeSocket = WebSocket<unknown>;

class Peer implements GameSocket {
  #native: NativeSocket | null;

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
): { port: number; close(): void } {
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
      handlers.onMessage(peers.get(ws)!, Buffer.copyBytesFrom(new Uint8Array(data)));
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
  return { port: boundPort, close: () => app.close() };
}
