import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createRoomStatusView, hallCardImagePath } from "../../hall/src/room-status-view";
import { browserFunctionSource } from "../../shared/browser-function-source";
import type {
  HallStatusRoom,
  HallStatusReact,
  HallStatusBadgeProps,
} from "../../hall/src/types";

interface Badge {
  type: "span";
  props: HallStatusBadgeProps;
  text: string;
}
interface Instance {
  state?: number;
  ref?: { current: { room: HallStatusRoom; at: number } };
  cleanup?: () => void;
  effect?: () => () => void;
}
function browser() {
  let now = 1000,
    sequence = 0,
    current!: Instance;
  const timers = new Map<number, () => void>(),
    cleared: number[] = [],
    delays: number[] = [];
  const React: HallStatusReact<Badge> = {
    useState(initial) {
      const instance = current;
      instance.state ??= initial();
      return [
        instance.state,
        (value) => {
          instance.state = value;
        },
      ];
    },
    useRef<T>(value: T): { current: T } {
      current.ref ??= { current: value as { room: HallStatusRoom; at: number } };
      return current.ref as { current: T };
    },
    useEffect(effect) {
      if (!current.cleanup) current.effect = effect;
    },
    createElement: (type, props, text) => ({ type, props, text }),
  };
  const create: typeof createRoomStatusView = vm.runInNewContext(
    "(" + browserFunctionSource(createRoomStatusView) + ")",
    {
      window: {
        setInterval(work: () => void, delay: number) {
          const id = ++sequence;
          timers.set(id, work);
          delays.push(delay);
          return id;
        },
        clearInterval(id: number) {
          cleared.push(id);
          timers.delete(id);
        },
      },
      Date: { now: () => now },
    },
  );
  const renderStatus = create(React),
    instances: Instance[] = [];
  return {
    timers,
    cleared,
    delays,
    mount() {
      const instance: Instance = {};
      instances.push(instance);
      return {
        render(room: HallStatusRoom) {
          current = instance;
          const badge = renderStatus({ room });
          if (instance.effect && !instance.cleanup) instance.cleanup = instance.effect();
          return badge;
        },
        unmount() {
          instance.cleanup?.();
          instance.cleanup = undefined;
        },
      };
    },
    advance(milliseconds: number) {
      now += milliseconds;
      for (const work of timers.values()) work();
    },
    dispose() {
      for (const instance of instances) instance.cleanup?.();
    },
  };
}
const room = (patch: Partial<HallStatusRoom> = {}): HallStatusRoom => ({
  roomId: 7,
  roomType: 58,
  gameStatus: 2,
  gameStatusStartTime: 990000,
  serverNow: 990000,
  gameStatusDuration: 10000,
  ...patch,
});

test("status contracts expose the original badge attributes and generic element result without assuming validated room fields", () => {
  const react: HallStatusReact<Badge> = {
    useState: (initial) => [initial(), () => {}],
    useRef: <T>(value: T) => ({ current: value }),
    useEffect() {},
    createElement: (type, props, text) => ({ type, props, text }),
  };
  const component: ({ room }: { room: HallStatusRoom }) => Badge = createRoomStatusView(react);
  assert.equal(typeof component, "function");
  const input: HallStatusRoom = { roomType: "58", gameStatus: "2" },
    image: string | undefined = hallCardImagePath(0);
  assert.equal(image, "/l01/img/cards/small/0.webp");
  const verify = () => {
    // @ts-expect-error Wire status values have not been validated as numbers.
    const state: number = input.gameStatus;
    // @ts-expect-error A factory must receive the used React hook capabilities.
    createRoomStatusView({ createElement: react.createElement });
    void state;
  };
  void verify;
});

test("independently rendered room badges share one timer and only the last unsubscribe releases its original handle", () => {
  const b = browser();
  try {
    const first = b.mount(),
      second = b.mount(),
      r1 = room(),
      r2 = room({ roomId: 8, gameStatusDuration: 5000 });
    assert.equal(first.render(r1).text, "下注中 10s");
    assert.equal(second.render(r2).text, "下注中 5s");
    assert.equal(b.timers.size, 1);
    assert.deepEqual(b.delays, [250]);
    b.advance(1100);
    assert.equal(first.render(r1).text, "下注中 9s");
    assert.equal(second.render(r2).text, "下注中 4s");
    first.unmount();
    assert.equal(b.timers.size, 1);
    assert.deepEqual(b.cleared, []);
    second.unmount();
    assert.equal(b.timers.size, 0);
    assert.deepEqual(b.cleared, [1]);
    const third = b.mount();
    assert.equal(third.render(room()).text, "下注中 10s");
    assert.equal(b.timers.size, 1);
    third.unmount();
    assert.deepEqual(b.cleared, [1, 2]);
  } finally {
    b.dispose();
  }
});

test("serialized status view keeps receipt time until the room reference changes and retains numeric status styling", () => {
  const b = browser();
  try {
    const card = b.mount(),
      r = room(),
      snapshot = structuredClone(r);
    card.render(r);
    b.advance(2100);
    assert.equal(card.render(r).text, "下注中 8s");
    r.gameStatusDuration = 5000;
    assert.equal(card.render(r).text, "下注中 3s");
    const updated = { ...r };
    assert.equal(card.render(updated).text, "下注中 5s");
    const stringStatus = card.render(room({ roomId: 0, gameRoomConfigId: "70", gameStatus: "2" }));
    assert.equal(stringStatus.text, "下注中 10s");
    assert.equal(stringStatus.props["data-room-status"], "70");
    assert.equal(stringStatus.props.style.color, "#f1d89a");
    const numeric = card.render(room());
    assert.equal(numeric.props.style.color, "#70e0a5");
    assert.equal(numeric.props.style.pointerEvents, "none");
    assert.equal(snapshot.gameStatusDuration, 10000);
    assert.equal(r.gameStatusStartTime, snapshot.gameStatusStartTime);
  } finally {
    b.dispose();
  }
});

test("invalid or expired clocks show the original sync text and serialized card paths retain zero, hidden and unknown input behavior", () => {
  const b = browser();
  try {
    const card = b.mount();
    for (const patch of [
      { gameStatus: 99 },
      { gameStatusDuration: -1 },
      { serverNow: "invalid" },
      { gameStatusStartTime: undefined },
    ])
      assert.equal(card.render(room(patch)).text, "状态同步中");
    assert.equal(card.render(room({ gameStatus: 0, gameStatusDuration: 0 })).text, "等待开局");
    const expiring = room({ gameStatusDuration: 1000 });
    card.render(expiring);
    b.advance(1000);
    assert.equal(card.render(expiring).text, "状态同步中");
    const image: typeof hallCardImagePath = vm.runInNewContext(
      "(" + browserFunctionSource(hallCardImagePath) + ")",
    );
    assert.equal(image(-1), "/l01/img/cards/small/card-back-blue.png");
    assert.equal(image(0), "/l01/img/cards/small/0.webp");
    assert.equal(image("-1"), "/l01/img/cards/small/-1.webp");
    assert.equal(image(undefined), undefined);
    assert.throws(() => image(Symbol("original")), { name: "TypeError" });
  } finally {
    b.dispose();
  }
});
