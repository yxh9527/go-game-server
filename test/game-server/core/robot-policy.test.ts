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
  setRobotPolicyProvider,
} from "../../../game-server/src/core/robot/policy";

test("defaultRobotPolicy is mode=off and parse falls back safely", () => {
  const defaults = defaultRobotPolicy();
  assert.equal(defaults.mode, "off");
  assert.equal(defaults.nonHundred.maxHumansPerTable, 1);
  assert.equal(defaults.hundred.botsEnabled, true);
  assert.equal(defaults.exemptions.mtt, true);
  assert.equal(parseRobotPolicy(null).mode, "off");
  assert.equal(parseRobotPolicy("not-json").mode, "off");
  assert.equal(parseRobotPolicy({ mode: "on" }).mode, "on");
  assert.equal(parseRobotPolicy({ mode: "on" }).nonHundred.maxHumansPerTable, 1);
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

test("allowsHumanSeat rejects a second human, allows bots, and exempts mtt", () => {
  const policy = parseRobotPolicy({
    mode: "on",
    nonHundred: { maxHumansPerTable: 1 },
    exemptions: { mtt: true },
  });
  const table = {
    members: [{ uid: 1, bot: false }],
  };
  assert.equal(policyAllowsHumanSeat(policy, table, { userId: 2, bot: false }), false);
  assert.equal(policyAllowsHumanSeat(policy, table, { userId: 90001, bot: true }), true);
  assert.equal(policyAllowsHumanSeat(policy, table, { userId: 1, bot: false }), true);
  assert.equal(
    policyAllowsHumanSeat(policy, { ...table, mtt: { id: 9 } }, { userId: 2, bot: false }),
    true,
  );
  assert.equal(policyMaxHumansPerTable(policy, table), 1);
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
  assert.equal(store.maxHumansPerTable({}), 1);
  assert.equal(store.allowsHumanSeat({ members: [{ uid: 1 }] }, { userId: 2 }), false);

  raw = JSON.stringify({ mode: "off", version: 4 });
  listeners[0]("4");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.snapshot().mode, "off");
  assert.equal(store.snapshot().version, 4);
  assert.equal(store.robotsEnabled(), false);
});

test("independentHumanRooms is off without provider and follows mode when injected", (t) => {
  t.after(() => setRobotPolicyProvider(null));
  setRobotPolicyProvider(null);
  assert.equal(independentHumanRooms(), false);
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "on" }));
  assert.equal(independentHumanRooms(), true);
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "off" }));
  assert.equal(independentHumanRooms(), false);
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
    assert.equal(independentHumanRooms(), true);
    assert.equal(allowsHumanSeat({ members: [{ uid: 1 }] }, { userId: 2 }), false);
    setRobotPolicyProvider(() => parseRobotPolicy({ mode: "off" }));
    assert.equal(robotsEnabled(), false);
    assert.equal(allowsHumanSeat({ members: [{ uid: 1 }] }, { userId: 2 }), true);
  } finally {
    setRobotPolicyProvider(null);
  }
});
