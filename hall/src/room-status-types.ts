/** Room status values are still interpreted by the original Number/label logic. */
export interface HallStatusRoom {
  roomId?: unknown;
  gameRoomConfigId?: unknown;
  roomType?: unknown;
  gameStatus?: unknown;
  gameStatusDuration?: unknown;
  gameStatusStartTime?: unknown;
  serverNow?: unknown;
}
export interface HallStatusBadgeProps {
  "data-room-status": string;
  "data-game-status": string;
  style: {
    position: "absolute";
    right: string;
    top: string;
    zIndex: number;
    borderRadius: string;
    padding: string;
    fontSize: string;
    lineHeight: string;
    background: string;
    color: string;
    pointerEvents: "none";
    whiteSpace: "nowrap";
  };
}
/** Minimal React capabilities used by the serialized factory; no runtime dependency. */
export interface HallStatusReact<Element> {
  useState(initial: () => number): [number, (now: number) => void];
  useRef<T>(value: T): { current: T };
  useEffect(effect: () => () => void, dependencies: readonly unknown[]): void;
  createElement(type: "span", props: HallStatusBadgeProps, text: string): Element;
}
