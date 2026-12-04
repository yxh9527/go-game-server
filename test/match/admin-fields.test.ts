import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createAdminFields } from "../fixtures/legacy-match-ui/admin-forms.ts";
import type {
  AdminFieldContext,
  AdminFieldData,
  AdminInputType,
  AdminMetadataKind,
  AdminMetadataOption,
} from "../fixtures/legacy-match-ui/admin-field-types.ts";

// Minimal fixture for the DOM capabilities used here, including value's native
// string conversion. Full-page syntax/UI regressions remain in existing tests.
class Element {
  children: Element[] = [];
  dataset: Record<string, string> = {};
  type = "";
  checked = false;
  disabled = false;
  min = "";
  step = "";
  private storedValue = "";
  private storedText = "";
  readonly tagName: string;
  constructor(tagName: string) {
    this.tagName = tagName;
  }
  set value(value: unknown) {
    this.storedValue = String(value);
  }
  get value() {
    return this.storedValue;
  }
  set textContent(value: unknown) {
    this.storedText = String(value);
  }
  get textContent() {
    return this.storedText;
  }
  append(...nodes: Element[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: Element[]) {
    this.children = [...nodes];
  }
  querySelectorAll(selector: string): Element[] {
    assert.equal(selector, "[data-field]");
    return this.children.flatMap((child) => [
      ...(child.dataset.field ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
}
function fixture() {
  let metadata: Partial<Record<AdminMetadataKind, readonly AdminMetadataOption[]>> = {
    tickets: [{ id: 1, name: "first ticket" }],
    blinds: [],
    awards: [],
  };
  const document = {
    createElement: (tag: string) => new Element(tag),
    createTextNode: (text: string) => {
      const node = new Element("#text");
      node.textContent = text;
      return node;
    },
  };
  const context: AdminFieldContext = {
    document: document as unknown as AdminFieldContext["document"],
    getMetadata: () => metadata,
  };
  return {
    context,
    container: new Element("div"),
    replace(value: typeof metadata) {
      metadata = value;
    },
  };
}
const html = (element: Element) => element as unknown as HTMLElement;
const fields = (container: Element) =>
  new Map(container.querySelectorAll("[data-field]").map((input) => [input.dataset.field, input]));

test("typed fields retain native values, locked controls, missing options and current metadata after an identity refresh", () => {
  const x = fixture(),
    helper = createAdminFields(x.context),
    row: AdminFieldData = {
      ticket_id: 99,
      init_point: 100,
      currency: "EUR",
      admin: { locked: true },
    };
  helper.buildMatchFields(html(x.container), row);
  const first = fields(x.container),
    ticket = first.get("ticket_id")!;
  assert.equal(first.get("championship_name")?.disabled, false);
  assert.equal(first.get("consults")?.disabled, false);
  assert.equal(first.get("init_point")?.disabled, true);
  assert.equal(first.get("force_show_card")?.checked, true);
  assert.equal(first.get("currency")?.value, "EUR");
  assert.equal(ticket.value, "99");
  assert.equal(ticket.dataset.initial, "99");
  assert.equal(ticket.dataset.numeric, "true");
  assert.ok(
    ticket.children.some((option) => option.value === "99" && option.textContent === "ID 99"),
  );
  x.replace({
    tickets: [
      { id: 2, name: "new ticket" },
      { id: 3, name: "disabled ticket", disabled: true },
    ],
    blinds: [],
    awards: [],
  });
  helper.buildMatchFields(html(x.container), { ticket_id: 2 }, true);
  const current = fields(x.container),
    select = current.get("ticket_id")!;
  assert.equal(current.has("start_time"), false);
  assert.deepEqual(
    select.children.map((option) => option.value),
    ["0", "2"],
  );
  assert.equal(select.value, "2");
  assert.equal(current.get("currency")?.value, "CNY");
  assert.equal(row.ticket_id, 99);
  assert.equal(row.init_point, 100);
});

test("form merging preserves unchanged JSON, ignores disabled fields and clears old prize JSON only for a changed award selection", () => {
  const x = fixture(),
    helper = createAdminFields(x.context),
    data: Record<string, unknown> = {
      init_point: 100,
      award_id: 5,
      award_json: "original-awards",
      custom: { retained: true },
    };
  helper.inputField(html(x.container), "init_point", "chips", "number", 100, 1);
  const award = helper.inputField(
    html(x.container),
    "award_id",
    "award",
    "select",
    5,
  ) as unknown as Element;
  award.dataset.numeric = "true";
  const disabled = helper.inputField(
    html(x.container),
    "register_gold",
    "fee",
    "number",
    100,
  ) as unknown as Element;
  disabled.disabled = true;
  disabled.value = 999;
  assert.equal(helper.mergeFields(html(x.container), data), data);
  assert.equal(data.award_json, "original-awards");
  assert.equal(data.register_gold, undefined);
  award.value = 6;
  assert.equal(helper.mergeFields(html(x.container), data), data);
  assert.equal(data.award_id, 6);
  assert.equal(data.award_json, "");
  const input = fields(x.container).get("init_point")!;
  input.value = "1.5";
  assert.throws(() => helper.mergeFields(html(x.container), data));
  input.value = 200;
  helper.mergeFields(html(x.container), data);
  assert.equal(data.init_point, 200);
  const checkbox = helper.inputField(
    html(x.container),
    "allow_ticket_pay",
    "ticket credit",
    "check",
    0,
  ) as unknown as Element;
  checkbox.checked = true;
  helper.mergeFields(html(x.container), data);
  assert.equal(data.allow_ticket_pay, 1);
  const extra = data.custom;
  Object.assign(data, {
    id: 9,
    agent_id: 7,
    admin: { locked: true },
    tournament_clock: {},
    create_time: 1,
    update_time: 2,
    current_player: 3,
    current_live_player: 2,
  });
  assert.equal(helper.cleanMatch(data), data);
  assert.equal(data.custom, extra);
  assert.equal(data.id, undefined);
  assert.equal(data.agent_id, undefined);
  assert.equal(data.admin, undefined);
  assert.equal(data.award_id, 6);
});

test("serialized field factory runs without module globals and keeps date, numeric and unknown metadata contracts", () => {
  const x = fixture(),
    context = vm.createContext({ Date, Number, String, Boolean, Error }),
    factory: typeof createAdminFields = vm.runInContext(
      "(" + createAdminFields.toString() + ")",
      context,
    ),
    helper = factory(x.context);
  assert.equal(helper.localDate(0), "");
  assert.throws(() => helper.localDate("invalid-date"));
  const instant = Date.UTC(2026, 11, 3, 5),
    date = helper.inputField(
      html(x.container),
      "start_time",
      "start",
      "date",
      instant,
    ) as unknown as Element;
  assert.equal(date.type, "datetime-local");
  assert.equal(date.dataset.date, "true");
  assert.equal(date.value, helper.localDate(instant));
  date.value = "2026-12-04T12:00";
  const data = helper.mergeFields(html(x.container), {});
  assert.equal(data.start_time, new Date("2026-12-04T12:00").getTime());
  const verify = (): void => {
    // @ts-expect-error Input controls use a finite supported type set.
    const type: AdminInputType = "script";
    // @ts-expect-error Field containers require DOM capabilities.
    helper.buildMatchFields({}, {});
    void type;
  };
  void verify;
});

test("real field module replacement retains old rendered control ownership and reads new metadata without rewriting existing edits", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-forms.ts", import.meta.url)),
    ]),
    x = fixture();
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-forms.ts") = await hot.load(0, 0),
      first = old.createAdminFields(x.context);
    first.buildMatchFields(html(x.container), { init_point: 100, ticket_id: 1 });
    const controls = fields(x.container),
      chips = controls.get("init_point")!;
    chips.value = 150;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminFields, next.createAdminFields);
    const current = next.createAdminFields(x.context);
    const data = { init_point: 100 };
    current.mergeFields(html(x.container), data);
    assert.equal(data.init_point, 150);
    assert.equal(fields(x.container).get("init_point"), chips);
    x.replace({ tickets: [{ id: 8, name: "new identity ticket" }], blinds: [], awards: [] });
    const other = new Element("div");
    first.buildMatchFields(html(other), { ticket_id: 8 });
    assert.deepEqual(
      fields(other)
        .get("ticket_id")
        ?.children.map((option) => option.value),
      ["0", "8"],
    );
    assert.equal(chips.value, "150");
    assert.equal(controls.get("ticket_id")?.value, "1");
  } finally {
    hot.close();
  }
});
