import assert from "node:assert/strict";
import test from "node:test";
import {
  allowsHumanSeat,
  createRobotPolicyStore,
  defaultRobotPolicy,
  hundredBotsEnabled,
  maxHumansPerTable,
  parseRobotPolicy,
  policyAllowsHumanSeat,
  policyHundredBotsEnabled,
  policyMaxHumansPerTable,
  policyRobotsEnabled,
  robotsEnabled,
  independentHumanRooms,
  seatedHumanCount,
  setRobotPolicyProvider,
  shouldSeatBotsFill,
  shouldSeatBotsVacate,
} from "../../../game-server/src/core/robot/policy";

test("defaultRobotPolicy is mode=off in prod and mode=on in dev when Redis is empty", () => {
  const defaults = defaultRobotPolicy();
  assert.equal(defaults.mode, "off");
  assert.equal(defaultRobotPolicy({ isDev: true }).mode, "on");
  assert.equal(defaults.nonHundred.maxHumansPerTable, 0);
  assert.equal(defaults.hundred.botsEnabled, true);
  assert.equal(defaults.exemptions.mtt, true);
  assert.equal(parseRobotPolicy(null).mode, "off");
  assert.equal(parseRobotPolicy(null, { isDev: true }).mode, "on");
  assert.equal(parseRobotPolicy("not-json").mode, "off");
  assert.equal(parseRobotPolicy({ mode: "on" }).mode, "on");
  assert.equal(parseRobotPolicy({ mode: "on" }).nonHundred.maxHumansPerTable, 0);
  assert.equal(parseRobotPolicy('{ "mode": "off", "hundred": { "botsEnabled": false } }').mode, "off");
  assert.equal(
    parseRobotPolicy({ mode: "on", hundred: { botsEnabled: false } }).hundred.botsEnabled,
    false,
  );
  assert.equal(parseRobotPolicy({ mode: "yes" }).mode, "off");
});

test("robotsEnabled and hundredBotsEnabled follow mode and hundred.botsEnabled", () => {
  const off = parseRobotPolicy({ mode: "off", hundred: { botsEnabled: true } });
  const on = parseRobotPolicy({ mode: "on", hundred: { botsEnabled: true } });
  const onBlocked = parseRobotPolicy({ mode: "on", hundred: { botsEnabled: false } });
  assert.equal(policyRobotsEnabled(off), false);
  assert.equal(policyHundredBotsEnabled(off), false);
  assert.equal(policyRobotsEnabled(on), true);
  assert.equal(policyHundredBotsEnabled(on), true);
  assert.equal(policyRobotsEnabled(onBlocked), true);
  assert.equal(policyHundredBotsEnabled(onBlocked), false);
});

test("agent overrides take priority over either default and invalid entries inherit", () => {
  const offByDefault = parseRobotPolicy({ mode: "off", agents: { 7: "on", 8: "invalid" } });
  const onByDefault = parseRobotPolicy({ mode: "on", agents: { 7: "off", 8: "invalid" } });
  assert.equal(policyRobotsEnabled(offByDefault, 7), true);
  assert.equal(policyHundredBotsEnabled(offByDefault, 7), true);
  assert.equal(policyRobotsEnabled(offByDefault, 8), false);
  assert.equal(policyRobotsEnabled(onByDefault, 7), false);
  assert.equal(policyHundredBotsEnabled(onByDefault, 7), false);
  assert.equal(policyRobotsEnabled(onByDefault, 8), true);
  assert.equal(policyRobotsEnabled(onByDefault), true);
  assert.equal(
    policyHundredBotsEnabled(parseRobotPolicy({
      mode: "off", agents: { 7: "on" }, hundred: { botsEnabled: false },
    }), 7),
    false,
  );

  const table = { agentId: 7, members: [{ uid: 1 }] };
  // agent 7 robots on (override) → default unlimited humans
  assert.equal(policyMaxHumansPerTable(offByDefault, table), Number.POSITIVE_INFINITY);
  assert.equal(policyAllowsHumanSeat(offByDefault, table, { userId: 2 }), true);
  assert.equal(
    policyAllowsHumanSeat(offByDefault, { ...table, members: [{ uid: 1 }, { uid: 3 }] }, {
      userId: 2,
    }),
    true,
  );
  // agent 7 robots off (override) → unlimited humans
  assert.equal(policyAllowsHumanSeat(onByDefault, table, { userId: 2 }), true);
  assert.equal(policyMaxHumansPerTable(offByDefault, { ...table, mtt: true }), Infinity);
});

test("allowsHumanSeat allows humans without cap; bots and mtt still ok", () => {
  const policy = parseRobotPolicy({
    mode: "on",
    nonHundred: { maxHumansPerTable: 1 },
    exemptions: { mtt: true },
  });
  const table = {
    members: [{ uid: 1, bot: false }],
  };
  // Humans unlimited: second human is always allowed even if config says max=1.
  assert.equal(policyAllowsHumanSeat(policy, table, { userId: 2, bot: false }), true);
  assert.equal(policyAllowsHumanSeat(policy, table, { userId: 90001, bot: true }), true);
  assert.equal(policyAllowsHumanSeat(policy, table, { userId: 1, bot: false }), true);
  assert.equal(
    policyAllowsHumanSeat(policy, { ...table, mtt: { id: 9 } }, { userId: 2, bot: false }),
    true,
  );
  assert.equal(policyMaxHumansPerTable(policy, table), Number.POSITIVE_INFINITY);
  assert.equal(policyMaxHumansPerTable(policy, { mtt: { id: 9 } }), Number.POSITIVE_INFINITY);
  assert.equal(
    policyMaxHumansPerTable(parseRobotPolicy({ mode: "off" }), table),
    Number.POSITIVE_INFINITY,
  );
});

test("createRobotPolicyStore loads redis, refreshes on notify, and exposes helpers", async () => {
  let raw: string | null = JSON.stringify({ mode: "on", version: 3, hundred: { botsEnabled: false } });
  const listeners: ((message: string) => void)[] = [];
  const store = createRobotPolicyStore({
    async get() {
      return raw;
    },
    subscribe(_channel, fn) {
      listeners.push(fn);
    },
  });
  assert.equal(store.snapshot().mode, "off");
  await store.start();
  assert.equal(store.snapshot().mode, "on");
  assert.equal(store.snapshot().version, 3);
  assert.equal(store.robotsEnabled(), true);
  assert.equal(store.hundredBotsEnabled(), false);
  assert.equal(store.maxHumansPerTable({}), Number.POSITIVE_INFINITY);
  assert.equal(store.allowsHumanSeat({ members: [{ uid: 1 }] }, { userId: 2 }), true);
  assert.equal(
    store.allowsHumanSeat({ members: [{ uid: 1 }, { uid: 3 }] }, { userId: 2 }),
    true,
  );

  raw = JSON.stringify({ mode: "off", agents: { 7: "on" }, version: 4 });
  listeners[0]("4");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.snapshot().mode, "off");
  assert.equal(store.snapshot().version, 4);
  assert.equal(store.robotsEnabled(), false);
  assert.equal(store.robotsEnabled(7), true);
  assert.equal(store.hundredBotsEnabled(7), true);

});

test("createRobotPolicyStore reconciles Redis version without notify", async (t) => {
  let tick: (() => void) | null = null;
  const handles: ReturnType<typeof setInterval>[] = [];
  t.mock.method(
    global,
    "setInterval",
    ((fn: () => void, ms?: number) => {
      tick = fn;
      const handle = setTimeout(() => {}, 1 << 30) as unknown as ReturnType<typeof setInterval>;
      handles.push(handle);
      assert.equal(ms, 30_000);
      return handle;
    }) as typeof setInterval,
  );
  t.after(() => {
    for (const handle of handles) clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
    t.mock.restoreAll();
  });

  let raw: string | null = JSON.stringify({ mode: "on", version: 1, updatedAt: 1 });
  const store = createRobotPolicyStore({
    async get() {
      return raw;
    },
    subscribe() {},
  });
  await store.start();
  assert.equal(store.snapshot().version, 1);
  raw = JSON.stringify({ mode: "off", version: 2, updatedAt: 2 });
  assert.ok(tick);
  tick!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.snapshot().mode, "off");
  assert.equal(store.snapshot().version, 2);
  assert.equal(store.robotsEnabled(), false);
});

test("independentHumanRooms is always false (humans unlimited for packing)", (t) => {
  t.after(() => setRobotPolicyProvider(null));
  setRobotPolicyProvider(null);
  assert.equal(independentHumanRooms(), false);
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "on" }));
  assert.equal(independentHumanRooms(), false);
  setRobotPolicyProvider(() =>
    parseRobotPolicy({ mode: "on", nonHundred: { maxHumansPerTable: 2 } }),
  );
  assert.equal(independentHumanRooms(), false);
  assert.equal(maxHumansPerTable({}), Number.POSITIVE_INFINITY);
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "off" }));
  assert.equal(independentHumanRooms(), false);
  setRobotPolicyProvider(null);
});

test("seat bots fill only at ≤1 human and vacate at ≥3 humans", (t) => {
  t.after(() => setRobotPolicyProvider(null));
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "on" }));
  assert.equal(seatedHumanCount({ members: [{ bot: false, point: 100 }] }), 1);
  assert.equal(shouldSeatBotsFill({ members: [{ bot: false, point: 100 }] }), true);
  assert.equal(
    shouldSeatBotsFill({
      members: [
        { bot: false, point: 100 },
        { bot: false, point: 100 },
      ],
    }),
    false,
  );
  assert.equal(
    shouldSeatBotsVacate({
      members: [
        { bot: false, point: 100 },
        { bot: false, point: 100 },
        { bot: false, point: 100 },
      ],
    }),
    true,
  );
  assert.equal(
    shouldSeatBotsVacate({
      members: [
        { bot: false, point: 100 },
        { bot: false, point: 100 },
        { bot: true, point: 100 },
      ],
    }),
    false,
  );
  setRobotPolicyProvider(null);
});

test("provider helpers stay permissive until boot injects a store snapshot", (t) => {
  t.after(() => setRobotPolicyProvider(null));
  try {
    setRobotPolicyProvider(null);
    assert.equal(robotsEnabled(), true);
    assert.equal(hundredBotsEnabled(), true);
    assert.equal(independentHumanRooms(), false);
    assert.equal(maxHumansPerTable({}), Number.POSITIVE_INFINITY);
    assert.equal(allowsHumanSeat({ members: [{ uid: 1 }] }, { userId: 2 }), true);
    setRobotPolicyProvider(() => parseRobotPolicy({ mode: "on" }));
    assert.equal(robotsEnabled(), true);
    assert.equal(independentHumanRooms(), false);
    assert.equal(maxHumansPerTable({}), Number.POSITIVE_INFINITY);
    assert.equal(allowsHumanSeat({ members: [{ uid: 1 }] }, { userId: 2 }), true);
    assert.equal(
      allowsHumanSeat({ members: [{ uid: 1 }, { uid: 3 }] }, { userId: 2 }),
      true,
    );
    setRobotPolicyProvider(() => parseRobotPolicy({ mode: "off" }));
    assert.equal(robotsEnabled(), false);
    assert.equal(allowsHumanSeat({ members: [{ uid: 1 }] }, { userId: 2 }), true);
  } finally {
    setRobotPolicyProvider(null);
  }
});
