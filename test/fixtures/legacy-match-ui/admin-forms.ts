import type {
  AdminFieldContext,
  AdminFieldDefinition,
  AdminInputType,
  AdminFieldData,
  AdminMetadataKind,
  AdminMetadataOption,
} from "./admin-field-types.ts";
import type { AdminMatchEditorContext, AdminEditorRow } from "./admin-editor-types.ts";
import type { AdminOperationContext, AdminOperationRow } from "./admin-operation-types.ts";
import type {
  AdminOperationSaveContext,
  AdminOperationSaveData,
  AdminSubmitEvent,
} from "./admin-save-types.ts";
import type { AdminMatchEventContext, AdminMatchEventHandlers } from "./admin-match-event-types.ts";
import type {
  AdminUiContext,
  AdminUiError,
  AdminUiWork,
  AdminPollingContext,
} from "./admin-ui-types.ts";
import type { AdminRefreshTicket } from "./admin-client-types.ts";
import type { AdminNavigationContext } from "./admin-navigation-types.ts";
import type { AdminListContext, AdminListRow, AdminMatchListRow } from "./admin-list-types.ts";
import type { AdminBootstrapContext, AdminPageElements } from "./admin-bootstrap-types.ts";
import type { AdminRequestOptions } from "./admin-client-types.ts";
import type { AdminIssueRequest } from "./admin-operation-types.ts";

export function createAdminFields({ document, getMetadata }: AdminFieldContext) {
  const fieldDefs: readonly AdminFieldDefinition[] = [
    ["championship_name", "比赛名称", "text"],
    ["consults", "说明", "text"],
    ["start_time", "开赛时间（本机时区）", "date"],
    ["min_player", "最低开赛人数", "number", 2],
    ["max_player", "最多人数（0 不限）", "number", 0],
    ["init_point", "初始比赛积分", "number", 1],
    ["register_gold", "报名费（最小积分）", "number", 0],
    ["service_gold", "服务费（最小积分）", "number", 0],
    ["currency", "币种", "text"],
    ["register_ticket", "必需门票张数", "number", 0],
    ["ticket_id", "门票种类", "tickets"],
    ["allow_ticket_pay", "允许门票抵扣", "check"],
    ["blinds_id", "盲注模板", "blinds"],
    ["small_blind", "未选模板时的小盲", "number", 1],
    ["big_blind", "未选模板时的大盲", "number", 1],
    ["award_id", "奖励模板", "awards"],
    ["delay_register_level", "延迟报名截止级别（0 不限）", "number", 0],
    ["delay_register_time", "延迟报名秒数（0 不限）", "number", 0],
    ["rebuy_time", "最多复活次数", "number", 0],
    ["register_time_limit", "开赛前报名窗口秒数（0 不限）", "number", 0],
    ["force_show_card", "强制亮牌", "check"],
  ];
  const localDate = (value: unknown): string => {
    if (!value) return "";
    const date = new Date(Number(value));
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  function inputField(
    parent: HTMLElement,
    key: string,
    label: string,
    type: AdminInputType,
    value?: unknown,
    min = 0,
  ): HTMLInputElement | HTMLSelectElement {
    const wrap = document.createElement("label");
    wrap.append(document.createTextNode(label + " "));
    const input = document.createElement(type === "select" ? "select" : "input");
    input.dataset.field = key;
    if (type !== "select")
      (input as HTMLInputElement).type =
        type === "date" ? "datetime-local" : type === "check" ? "checkbox" : type;
    if (type === "number") {
      (input as HTMLInputElement).min = min as unknown as string;
      (input as HTMLInputElement).step = "1";
    }
    if (type === "check")
      (input as HTMLInputElement).checked = Number(value) === 1 || value === true;
    else input.value = (type === "date" ? localDate(value) : (value ?? "")) as string;
    if (type === "date") input.dataset.date = "true";
    input.dataset.initial =
      type === "check" ? String((input as HTMLInputElement).checked) : input.value;
    wrap.append(input);
    parent.append(wrap);
    return input;
  }
  function buildMatchFields(
    container: HTMLElement,
    row: AdminFieldData,
    forSchedule = false,
  ): void {
    container.replaceChildren();
    for (const [key, label, type, min] of fieldDefs) {
      if (forSchedule && key === "start_time") continue;
      let input: HTMLInputElement | HTMLSelectElement;
      if (["tickets", "blinds", "awards"].includes(type)) {
        input = inputField(container, key, label, "select");
        const rows = (getMetadata()[type as AdminMetadataKind] || []).filter(
            (row) => !row.disabled,
          ),
          options: AdminMetadataOption[] = [{ id: 0, name: "不选择" }, ...rows];
        if (row[key] && !options.some((r) => Number(r.id) === Number(row[key])))
          options.push({ id: Number(row[key]), name: "ID " + row[key] });
        for (const option of options) {
          const o = document.createElement("option");
          o.value = option.id as string;
          o.textContent = (option.name || String(option.id)) as string;
          input.append(o);
        }
        input.value = Number(row[key] || 0) as unknown as string;
        input.dataset.initial = input.value;
        input.dataset.numeric = "true";
      } else
        input = inputField(
          container,
          key,
          label,
          type as AdminInputType,
          row[key] ??
            (type === "check"
              ? key === "force_show_card"
                ? 1
                : 0
              : key === "currency"
                ? "CNY"
                : ""),
          min,
        );
      input.disabled = Boolean(
        row.admin?.locked && !["championship_name", "consults"].includes(key),
      );
    }
  }
  function mergeFields(
    container: HTMLElement,
    data: Record<string, unknown>,
  ): Record<string, unknown> {
    for (const input of container.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
      "[data-field]",
    )) {
      const value = input.type === "checkbox" ? String(input.checked) : input.value;
      if (input.disabled || value === input.dataset.initial) continue;
      let converted =
        input.type === "checkbox"
          ? Number((input as HTMLInputElement).checked)
          : input.type === "number" || input.dataset.numeric
            ? Number(value)
            : input.dataset.date
              ? new Date(value).getTime()
              : value;
      if (typeof converted === "number" && !Number.isSafeInteger(converted))
        throw Error("请输入有效的整数或时间");
      if (input.dataset.field === "award_id" && converted !== Number(data.award_id || 0))
        data.award_json = "";
      data[input.dataset.field!] = converted;
    }
    return data;
  }
  function cleanMatch(data: Record<string, unknown>): Record<string, unknown> {
    for (const key of [
      "id",
      "agent_id",
      "admin",
      "tournament_clock",
      "create_time",
      "update_time",
      "current_player",
      "current_live_player",
    ])
      delete data[key];
    return data;
  }
  return { localDate, inputField, buildMatchFields, mergeFields, cleanMatch };
}

export const managementMarkup = String.raw`
<section id="operations" class="hide"><h2>排期与模板</h2>
<label>管理项目 <select id="operationKind"><option value="schedules">比赛排期</option><option value="tickets">门票种类</option><option value="ticket-rates">门票兑换比例</option><option value="awards">奖励模板</option></select></label><button id="newOperation">新增</button><p id="operationHint"></p><div class="scroll"><table><thead id="operationHead"></thead><tbody id="operationRows"></tbody></table></div>
<form id="operationEditor" class="hide"><h3 id="operationTitle"></h3><div id="operationFields"></div><div id="scheduleMatchFields"></div><details><summary>奖励／排期高级配置</summary><textarea id="operationData" aria-label="模板配置 JSON"></textarea></details><button type="submit">保存</button><button type="button" id="closeOperation">关闭</button></form></section>`;

export function createAdminMatchEditor({
  state,
  adminRequests,
  api,
  el,
  setEditorLoading,
  buildMatchFields,
  mergeFields,
  cleanMatch,
}: AdminMatchEditorContext) {
  async function fetchMetadata() {
    const scope = adminRequests.sync(),
      version = ++state.metadataVersion;
    const results = await Promise.allSettled(
      ["tickets", "blinds", "awards"].map((kind) => api("/" + kind)),
    );
    adminRequests.assertScope(scope);
    if (version !== state.metadataVersion) throw adminRequests.stale();
    (["tickets", "blinds", "awards"] as const).forEach(
      (kind, i) =>
        (state.metadata[kind] =
          results[i].status === "fulfilled"
            ? (results[i] as PromiseFulfilledResult<readonly AdminMetadataOption[]>).value
            : []),
    );
  }
  async function openMatch(row: AdminEditorRow) {
    const scope = adminRequests.sync(),
      version = ++state.matchEditorVersion;
    setEditorLoading(el("matchEditor"), true);
    el("matchFields").replaceChildren();
    el("matchTitle").textContent = "正在加载比赛配置…";
    state.matchId = Number(row.id || 0);
    state.originalMatch = structuredClone(row);
    el("matchData").value = JSON.stringify(row, null, 2);
    el("matchEditor").classList.remove("hide");
    await fetchMetadata();
    adminRequests.assertScope(scope);
    if (version !== state.matchEditorVersion) throw adminRequests.stale();
    buildMatchFields(el("matchFields"), row);
    el("matchTitle").textContent = state.matchId ? "编辑比赛 " + state.matchId : "新建比赛";
    setEditorLoading(el("matchEditor"), false);
  }
  function readMatchFields() {
    const data = cleanMatch(
      mergeFields(el("matchFields"), JSON.parse(el("matchData").value) as Record<string, unknown>),
    );
    if (!state.matchId) return data;
    return Object.fromEntries(
      Object.entries(data).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(state.originalMatch[key]),
      ),
    );
  }
  return { fetchMetadata, openMatch, readMatchFields };
}

export function createAdminOperationEditor({
  state,
  adminRequests,
  el,
  setEditorLoading,
  document,
  inputField,
  fetchMetadata,
  buildMatchFields,
  getRandomValues,
}: AdminOperationContext) {
  async function openOperation(row: AdminOperationRow = {}) {
    const scope = adminRequests.sync(),
      version = ++state.operationEditorVersion;
    setEditorLoading(el("operationEditor"), true);
    el("operationData").value = "";
    state.issueRequest = null;
    const kind = el("operationKind").value;
    state.operationId = Number(row.id || 0);
    state.originalOperation = structuredClone(row);
    el("operationEditor").classList.remove("hide");
    el("operationFields").replaceChildren();
    el("scheduleMatchFields").replaceChildren();
    el("operationTitle").textContent = (state.operationId ? "编辑" : "新增") + " " + kind;
    let data: Record<string, unknown> = { ...row };
    if (kind === "schedules") {
      data = {
        schedule_kind: "daily",
        timezone: "Asia/Shanghai",
        daily_time: "12:00",
        start_time: Date.now() + 3600000,
        enabled: 1,
        ...row,
      };
      const input = inputField(el("operationFields"), "schedule_kind", "类型", "select");
      for (const [v, text] of [
        ["daily", "日常赛"],
        ["once", "定时赛"],
      ]) {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = text;
        input.append(o);
      }
      input.value = data.schedule_kind as string;
      input.dataset.initial = input.value;
      for (const [key, label, type] of [
        ["timezone", "运营时区", "text"],
        ["daily_time", "每日开赛时间 HH:mm", "text"],
        ["start_time", "定时开赛（本机时区）", "date"],
        ["enabled", "启用", "check"],
      ])
        inputField(el("operationFields"), key, label, type as AdminInputType, data[key]);
      const template = row.payload
        ? (JSON.parse(row.payload as string) as AdminFieldData)
        : {
            championship_name: "",
            init_point: 10000,
            min_player: 2,
            max_player: 100,
            register_gold: 0,
            service_gold: 0,
            small_blind: 10,
            big_blind: 20,
            currency: "CNY",
          };
      await fetchMetadata();
      adminRequests.assertScope(scope);
      if (version !== state.operationEditorVersion) throw adminRequests.stale();
      buildMatchFields(el("scheduleMatchFields"), template, true);
      data.match = template;
      delete data.payload;
    } else if (kind === "tickets") {
      data = { name: "", price: 0, currency: "CNY", match_id: 0, num: 0, remain: 0, ...row };
      for (const [key, label, type] of [
        ["name", "门票名称", "text"],
        ["price", "面值（最小积分）", "number"],
        ["currency", "币种", "text"],
        ["match_id", "限定比赛 ID（0 通用）", "number"],
        ["num", "发行量", "number"],
        ["remain", "剩余库存（自动计算）", "number"],
      ]) {
        const input = inputField(
          el("operationFields"),
          key,
          label,
          type as AdminInputType,
          data[key],
        );
        if (key === "remain") input.disabled = true;
      }
    } else if (kind === "ticket-rates") {
      data = { currency: "CNY", rate: 100, ...row };
      inputField(el("operationFields"), "currency", "币种", "text", data.currency);
      inputField(el("operationFields"), "rate", "每显示货币单位所需门票数", "number", data.rate, 1);
    } else {
      data = { name: "", detail: [], ...row };
      inputField(el("operationFields"), "name", "奖励模板名称", "text", data.name);
      const label = document.createElement("p");
      label.textContent =
        "奖励明细在高级配置 detail 中填写：每名次 items 可包含 money（带币种）及 ticket（带门票 ID），金额使用最小积分单位。";
      el("operationFields").append(label);
    }
    el("operationData").value = JSON.stringify(data, null, 2);
    setEditorLoading(el("operationEditor"), false);
  }
  function openIssue(row: AdminOperationRow) {
    state.operationEditorVersion++;
    setEditorLoading(el("operationEditor"), false);
    const parent = el("operationFields");
    parent.replaceChildren();
    el("scheduleMatchFields").replaceChildren();
    el("operationEditor").classList.remove("hide");
    el("operationTitle").textContent = "发放门票：" + row.name;
    const bytes = getRandomValues(new Uint8Array(16));
    state.issueRequest = {
      id: row.id,
      count: 1,
      userId: 0,
      requestId: "ticket:" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
    };
    inputField(parent, "userId", "玩家 ID", "number", "", 1);
    inputField(parent, "count", "发放张数（最多 1000）", "number", 1, 1);
    const p = document.createElement("p");
    p.textContent =
      "从库存发到所选代理的真人账户。同一请求失败重试沿用原编号，成功后再次发放需重新打开。";
    parent.append(p);
    el("operationData").value = JSON.stringify(state.issueRequest, null, 2);
  }
  return { openOperation, openIssue };
}

export function createAdminOperationSubmissions({
  state,
  adminRequests,
  el,
  submitForm,
  mergeFields,
  cleanMatch,
  editorRequest,
  loadOperations,
  notice,
}: AdminOperationSaveContext) {
  const saveOperation = (e: AdminSubmitEvent) => {
    e.preventDefault();
    submitForm(el("operationEditor"), async () => {
      const scope = adminRequests.sync(),
        version = state.operationEditorVersion,
        id = state.operationId;
      const kind = el("operationKind").value,
        data = mergeFields(
          el("operationFields"),
          JSON.parse(el("operationData").value) as AdminOperationSaveData,
        );
      if (kind === "schedules") {
        data.match = cleanMatch(
          mergeFields(el("scheduleMatchFields"), data.match as Record<string, unknown>),
        );
        delete (data.match as Record<string, unknown>).state;
        delete (data.match as Record<string, unknown>).start_time;
      }
      delete data.id;
      delete data.create_time;
      delete data.update_time;
      delete data.agent_id;
      const check = () => {
        adminRequests.assertScope(scope);
        if (version !== state.operationEditorVersion || kind !== el("operationKind").value)
          throw adminRequests.stale();
      };
      await editorRequest(
        check,
        "/" + kind + (id && kind !== "ticket-rates" ? "/" + id : ""),
        id || kind === "ticket-rates" ? "PUT" : "POST",
        data,
      );
      el("operationEditor").classList.add("hide");
      await loadOperations();
      notice("已保存");
    });
  };
  const submitOperation = (e: AdminSubmitEvent) => {
    if (!state.issueRequest) return saveOperation(e);
    e.preventDefault();
    submitForm(el("operationEditor"), async () => {
      const scope = adminRequests.sync(),
        version = state.operationEditorVersion,
        original = { ...state.issueRequest },
        data = mergeFields(el("operationFields"), original);
      const check = () => {
        adminRequests.assertScope(scope);
        if (
          version !== state.operationEditorVersion ||
          state.issueRequest?.requestId !== original.requestId
        )
          throw adminRequests.stale();
      };
      await editorRequest(check, "/tickets/" + original.id + "/issue", "POST", data);
      state.issueRequest = null;
      el("operationEditor").classList.add("hide");
      await loadOperations();
      notice("门票已发放");
    });
  };
  return { saveOperation, submitOperation };
}

export function createAdminMatchEvents({
  state,
  el,
  adminRequests,
  submitForm,
  editorRequest,
  run,
  openMatch,
  readMatchFields,
  load,
}: AdminMatchEventContext): AdminMatchEventHandlers {
  const newBlind = () => {
    state.blindEditorVersion++;
    state.blindId = 0;
    el("blindName").value = "";
    el("blindData").value = JSON.stringify(
      [
        { level: 1, min: 10, max: 20, bet: 0, interval: 300, type: 1 },
        { level: 2, min: 20, max: 40, bet: 0, interval: 0, type: 1 },
      ],
      null,
      2,
    );
    el("blindEditor").classList.remove("hide");
  };
  const submitBlind = (e: AdminSubmitEvent) => {
    e.preventDefault();
    submitForm(el("blindEditor"), async () => {
      const scope = adminRequests.sync(),
        version = state.blindEditorVersion,
        id = state.blindId,
        data = { name: el("blindName").value, data: JSON.parse(el("blindData").value) as unknown };
      const check = () => {
        adminRequests.assertScope(scope);
        if (version !== state.blindEditorVersion) throw adminRequests.stale();
      };
      await editorRequest(check, "/blinds" + (id ? "/" + id : ""), id ? "PUT" : "POST", data);
      el("blindEditor").classList.add("hide");
      await load();
    });
  };
  const newMatch = () =>
    run(() =>
      openMatch({
        championship_name: "",
        state: 0,
        start_time: Date.now() + state.serverOffset + 3600000,
        init_point: 10000,
        min_player: 2,
        max_player: 100,
        register_gold: 0,
        service_gold: 0,
        small_blind: 10,
        big_blind: 20,
      }),
    );
  const submitMatch = (e: AdminSubmitEvent) => {
    e.preventDefault();
    submitForm(el("matchEditor"), async () => {
      const scope = adminRequests.sync(),
        version = state.matchEditorVersion,
        id = state.matchId,
        data = readMatchFields();
      const check = () => {
        adminRequests.assertScope(scope);
        if (version !== state.matchEditorVersion) throw adminRequests.stale();
      };
      await editorRequest(check, "/matches" + (id ? "/" + id : ""), id ? "PUT" : "POST", data);
      el("matchEditor").classList.add("hide");
      await load();
    });
  };
  const closeBlind = () => {
    state.blindEditorVersion++;
    el("blindEditor").classList.add("hide");
  };
  const closeMatch = () => {
    state.matchEditorVersion++;
    el("matchEditor").classList.add("hide");
  };
  return { newBlind, submitBlind, newMatch, submitMatch, closeBlind, closeMatch };
}

export function createAdminUi({
  document,
  el,
  adminRequests,
  adminSubmissions,
  api,
  adminRefresh,
}: AdminUiContext) {
  function notice(message: unknown, error = false): void {
    el("notice").textContent = message as string;
    el("notice").dataset.error = String(error);
  }
  async function run(work: AdminUiWork): Promise<void> {
    const scope = adminRequests.sync();
    try {
      await work();
    } catch (error) {
      if (!(error as AdminUiError).staleAdminRequest && scope === adminRequests.sync())
        notice((error as AdminUiError).message, true);
    }
  }
  function updateEditorControls(form: HTMLElement): void {
    const blocked = form.dataset.loading === "true" || form.getAttribute("aria-busy") === "true";
    for (const button of form.querySelectorAll<HTMLButtonElement>('button[type="submit"]'))
      button.disabled = blocked;
  }
  function setEditorLoading(form: HTMLElement, loading: boolean): void {
    form.dataset.loading = String(loading);
    updateEditorControls(form);
  }
  function submitForm(form: HTMLElement, work: AdminUiWork) {
    if (form.dataset.loading === "true") {
      notice("表单仍在加载，请稍后保存。", true);
      return false;
    }
    return adminSubmissions.submit(form, async () => {
      form.setAttribute("aria-busy", "true");
      updateEditorControls(form);
      try {
        await run(work);
      } finally {
        form.removeAttribute("aria-busy");
        updateEditorControls(form);
      }
    });
  }
  async function editorRequest(
    check: () => unknown,
    path: string,
    method?: string,
    body?: unknown,
  ): Promise<unknown> {
    try {
      return await api(path, method, body);
    } finally {
      check();
    }
  }
  async function viewRequest<T = unknown>(
    ticket: AdminRefreshTicket<number, string>,
    path: string,
  ): Promise<T> {
    try {
      return (await api(path)) as T;
    } finally {
      adminRefresh.assertCurrent(ticket);
    }
  }
  function button(label: string, work: AdminUiWork): HTMLButtonElement {
    const scope = adminRequests.sync(),
      b = document.createElement("button");
    b.textContent = label;
    b.type = "button";
    b.onclick = () => {
      if (scope !== adminRequests.sync()) {
        notice("管理身份已变更，请刷新后重试。", true);
        return;
      }
      b.disabled = true;
      run(work).finally(() => (b.disabled = false));
    };
    return b;
  }
  function cell(row: HTMLElement, text: unknown): HTMLTableCellElement {
    const td = document.createElement("td");
    td.textContent = text == null ? "" : String(text);
    row.append(td);
    return td;
  }
  return {
    notice,
    run,
    updateEditorControls,
    setEditorLoading,
    submitForm,
    editorRequest,
    viewRequest,
    button,
    cell,
  };
}

export function installAdminPolling({
  state,
  document,
  el,
  adminRequests,
  adminRefresh,
  renderMatches,
  run,
  viewRequest,
  setInterval,
  clearInterval,
  addEventListener,
}: AdminPollingContext) {
  const pageTimer = setInterval(() => {
    if (document.hidden || state.tab !== "matches") return;
    adminRequests.sync();
    renderMatches();
    if (!el("token").value || Date.now() - state.lastRefresh < 5000) return;
    const ticket = adminRefresh.background();
    if (!ticket) return;
    state.lastRefresh = Date.now();
    run(async () => {
      try {
        state.matches = await viewRequest(ticket, "/matches");
        if (state.matches[0]?.admin?.serverNow)
          state.serverOffset = state.matches[0].admin.serverNow - Date.now();
        renderMatches();
      } finally {
        adminRefresh.finish(ticket);
      }
    });
  }, 1000);
  addEventListener("pagehide", () => clearInterval(pageTimer), { once: true });
  return pageTimer;
}

export function createAdminNavigation({
  state,
  adminRefresh,
  el,
  notice,
  run,
  load,
  loadOperations,
  openOperation,
}: AdminNavigationContext) {
  function resetAdminIdentity() {
    adminRefresh.invalidate();
    state.matches = [];
    state.blinds = [];
    state.matchId = 0;
    state.blindId = 0;
    state.serverOffset = 0;
    state.originalMatch = {};
    state.operations = [];
    state.operationId = 0;
    state.originalOperation = {};
    state.metadata = { tickets: [], blinds: [], awards: [] };
    state.issueRequest = null;
    state.matchEditorVersion++;
    state.blindEditorVersion++;
    state.operationEditorVersion++;
    state.metadataVersion++;
    state.lastRefresh = Date.now();
    for (const id of [
      "matchRows",
      "blindRows",
      "operationRows",
      "operationHead",
      "financeDetails",
      "matchFields",
      "operationFields",
      "scheduleMatchFields",
    ] as const)
      el(id).replaceChildren();
    for (const id of ["matchEditor", "blindEditor", "operationEditor"] as const)
      el(id).classList.add("hide");
    for (const id of ["matchData", "blindData", "operationData"] as const) el(id).value = "";
    notice("管理身份已变更，请刷新后继续。");
  }
  function switchTab(next: string): void {
    state.tab = next;
    adminRefresh.invalidate();
    el("matches").classList.toggle("hide", next !== "matches");
    el("blinds").classList.toggle("hide", next !== "blinds");
    el("operations").classList.toggle("hide", next !== "operations");
    run(load);
  }
  const changeOperationKind = () => {
    adminRefresh.invalidate();
    state.operationEditorVersion++;
    el("operationEditor").classList.add("hide");
    el("operationRows").replaceChildren();
    run(loadOperations);
  };
  const newOperation = () => run(() => openOperation());
  const closeOperation = () => {
    state.operationEditorVersion++;
    el("operationEditor").classList.add("hide");
  };
  return { resetAdminIdentity, switchTab, changeOperationKind, newOperation, closeOperation };
}

export function createAdminLists({
  state: pageState,
  states,
  document,
  el,
  adminRequests,
  adminRefresh,
  viewRequest,
  api,
  button,
  cell,
  notice,
  confirm,
  prompt,
  openMatch,
  openOperation,
  openIssue,
}: AdminListContext) {
  function matchView(m: AdminMatchListRow) {
    const a = m.admin || {},
      at = Date.now() + pageState.serverOffset,
      c = m.tournament_clock || {},
      paused = c.pauseRequested || a.pause?.paused;
    const late =
      a.lateOpen &&
      !paused &&
      (!a.lateDeadline || at < a.lateDeadline) &&
      (!c.nextBlindAt || at < c.nextBlindAt);
    const state = paused
      ? c.pauseAt != null
        ? c.autoPauseIndex != null
          ? "自动暂停点（待管理员恢复）"
          : "已暂停"
        : "等待本局结束后暂停"
      : late
        ? "延迟报名中"
        : states[Number(m.state)] || "未知状态";
    let window = a.lateLevel! > 0 ? "截止第 " + a.lateLevel + " 级" : "";
    if (a.lateDeadline) {
      const remaining = Math.max(0, Math.ceil((a.lateDeadline - (c.pauseAt ?? at)) / 1000));
      window +=
        (window ? "；" : "") +
        "剩余 " +
        Math.floor(remaining / 60) +
        "分" +
        (remaining % 60) +
        "秒";
    }
    if (!window) window = "未开启";
    else if (Number(m.state) === 2 && !late && !paused) window = "已截止（" + window + "）";
    return { state, late, paused, window };
  }
  function renderMatches() {
    el("matchRows").replaceChildren();
    for (const m of pageState.matches) {
      const view = matchView(m),
        filter = el("stateFilter").value,
        a = m.admin || {};
      if (
        (a.archived && !el("showArchived").checked) ||
        (el("pendingOnly").checked && !(a.refundsPending || a.prizesPending || a.paymentsPending))
      )
        continue;
      if (
        filter === "late"
          ? !view.late
          : filter === "paused"
            ? !view.paused
            : filter !== "" && Number(m.state) !== Number(filter)
      )
        continue;
      const tr = document.createElement("tr");
      cell(tr, m.id);
      cell(tr, m.championship_name + (a.archived ? "（已归档）" : ""));
      cell(tr, view.state);
      cell(tr, view.window);
      cell(tr, m.start_time ? new Date(Number(m.start_time)).toLocaleString() : "未设置");
      cell(tr, (m.current_player || 0) + " / " + (m.max_player || "不限"));
      cell(tr, "待退款 " + (a.refundsPending || 0) + "；待派奖 " + (a.prizesPending || 0));
      const actions = cell(tr, "");
      actions.append(button("查看 / 编辑", async () => openMatch(m)));
      if (Number(m.state) === 0)
        actions.append(
          button("开放报名", async () => {
            await api("/matches/" + m.id + "/state", "PUT", { state: 1 });
            await load();
          }),
        );
      if ([0, 1].includes(Number(m.state)))
        actions.append(
          button("取消比赛", async () => {
            if (!confirm("确认取消比赛并全额退款？")) return;
            await api("/matches/" + m.id + "/state", "PUT", { state: 4 });
            await load();
          }),
        );
      if (Number(m.state) === 2)
        actions.append(
          button("终止并全退", async () => {
            const reason = prompt("请输入终止原因（1 至 300 字）");
            if (!reason) return;
            await api("/matches/" + m.id + "/terminate", "POST", { reason });
            await load();
          }),
        );
      if (Number(m.state) === 2)
        actions.append(
          button(view.paused ? "恢复比赛" : "暂停比赛", async () => {
            await api("/matches/" + m.id + "/pause", "PUT", { paused: !view.paused });
            await load();
          }),
        );
      if (Number(m.state) === 0)
        actions.append(
          button("删除草稿", async () => {
            if (!confirm("仅无报名、无资金记录的草稿可以删除，确认继续？")) return;
            await api("/matches/" + m.id, "DELETE");
            await load();
          }),
        );
      if ([3, 4].includes(Number(m.state)) && !a.archived)
        actions.append(
          button("归档", async () => {
            await api("/matches/" + m.id + "/archive", "POST", {});
            await load();
          }),
        );
      actions.append(
        button("资金进度", async () => showFinance(m)),
        button("运行详情", async () => {
          const info = await api("/matches/" + m.id + "/runtime");
          notice(JSON.stringify(info, null, 2));
        }),
      );
      el("matchRows").append(tr);
    }
  }
  function renderBlinds() {
    el("blindRows").replaceChildren();
    for (const b of pageState.blinds) {
      const tr = document.createElement("tr");
      cell(tr, b.id);
      cell(tr, b.name);
      let data: unknown = [];
      try {
        data = typeof b.data === "string" ? JSON.parse(b.data) : b.data;
      } catch {}
      cell(tr, Array.isArray(data) ? data.length : "配置有误");
      const actions = cell(tr, "");
      actions.append(
        button("编辑", async () => {
          pageState.blindEditorVersion++;
          pageState.blindId = b.id;
          el("blindName").value = b.name as string;
          el("blindData").value = JSON.stringify(data, null, 2) as string;
          el("blindEditor").classList.remove("hide");
        }),
        button("删除", async () => {
          if (!confirm("确认删除盲注模板？已被引用的模板不能删除。")) return;
          await api("/blinds/" + b.id, "DELETE");
          await load();
        }),
      );
      el("blindRows").append(tr);
    }
  }
  async function load() {
    if (pageState.tab === "operations") return loadOperations();
    const ticket = adminRefresh.foreground();
    notice("正在读取…");
    try {
      if (pageState.tab === "matches") {
        const rows = await viewRequest<AdminMatchListRow[]>(ticket, "/matches");
        pageState.matches = rows;
        if (pageState.matches[0]?.admin?.serverNow)
          pageState.serverOffset = pageState.matches[0].admin.serverNow - Date.now();
        renderMatches();
      } else {
        pageState.blinds = await viewRequest<AdminListRow[]>(ticket, "/blinds");
        renderBlinds();
      }
      notice("已更新");
    } finally {
      adminRefresh.finish(ticket);
    }
  }
  function showFinance(m: AdminMatchListRow) {
    const a = m.admin || {},
      root = el("financeDetails");
    root.replaceChildren();
    const title = document.createElement("h3");
    title.textContent = "比赛 " + m.id + " 资金处理";
    root.append(title);
    const info = document.createElement("p");
    info.textContent =
      "待扣款 " +
      (a.paymentsPending || 0) +
      "；待退款 " +
      (a.refundsPending || 0) +
      "；退款完成 " +
      (a.refundsCompleted || 0) +
      "；待派奖 " +
      (a.prizesPending || 0) +
      "；派奖完成 " +
      (a.prizesPaid || 0);
    root.append(info);
    if (a.cancelReason) {
      const reason = document.createElement("p");
      reason.textContent = "取消／作废原因：" + a.cancelReason;
      root.append(reason);
    }
    for (const error of a.errors || []) {
      const p = document.createElement("p");
      p.textContent = "玩家 " + (error.userId || "未知") + "：" + error.message;
      root.append(p);
    }
    if (!(a.errors || []).length) {
      const p = document.createElement("p");
      p.textContent = "当前没有记录到处理错误。待处理项目由既有调度继续重试。";
      root.append(p);
    }
  }
  async function loadOperations() {
    if (pageState.tab !== "operations") return;
    const scope = adminRequests.sync(),
      version = ++pageState.operationListVersion;
    const ticket = adminRefresh.foreground();
    notice("正在读取…");
    try {
      const kind = el("operationKind").value,
        rows = await viewRequest<AdminListRow[]>(ticket, "/" + kind);
      adminRequests.assertScope(scope);
      if (version !== pageState.operationListVersion || kind !== el("operationKind").value)
        throw adminRequests.stale();
      pageState.operations = rows;
      el("operationHead").replaceChildren();
      const header = document.createElement("tr");
      for (const text of ["ID / 币种", "名称 / 配置", "状态 / 数量", "操作"]) {
        const th = document.createElement("th");
        th.textContent = text;
        header.append(th);
      }
      el("operationHead").append(header);
      el("operationRows").replaceChildren();
      el("operationHint").textContent =
        kind === "schedules"
          ? "日常赛按运营时区生成独立场次；停用排期不取消已生成比赛。"
          : kind === "ticket-rates"
            ? "比例 100 表示 100 张票抵 1 个显示货币单位；CNY 下 1 张抵 1 分。"
            : "公共门票和模板配置仅平台管理员可管理。";
      for (const row of pageState.operations) {
        const tr = document.createElement("tr");
        cell(tr, row.id || row.currency);
        cell(tr, row.name || row.schedule_kind || row.currency);
        cell(
          tr,
          kind === "schedules"
            ? (Number(row.enabled) ? "启用" : "停用") +
                "；" +
                row.timezone +
                "；" +
                (row.daily_time || new Date(Number(row.start_time)).toLocaleString())
            : kind === "ticket-rates"
              ? row.rate
              : kind === "tickets"
                ? "发行 " + row.num + "；剩余 " + row.remain
                : "奖励模板",
        );
        const actions = cell(tr, "");
        if (row.disabled) cell(tr, "已停用");
        else actions.append(button("编辑", async () => openOperation(row)));
        if (kind === "schedules")
          actions.append(
            button(Number(row.enabled) ? "停用" : "启用", async () => {
              await api("/schedules/" + row.id, "PUT", {
                ...row,
                enabled: !Number(row.enabled),
                match: JSON.parse(row.payload as string),
              });
              await loadOperations();
            }),
          );
        if (kind === "tickets" && !row.disabled)
          actions.append(
            button("发放给玩家", async () => openIssue(row)),
            button("停用／删除种类", async () => {
              if (
                !confirm("停止新增运营发放并从新比赛选择中移除；已发门票和原比赛权益保留。确认？")
              )
                return;
              await api("/tickets/" + row.id, "DELETE");
              await loadOperations();
            }),
          );
        el("operationRows").append(tr);
      }
      notice("已更新");
    } finally {
      adminRefresh.finish(ticket);
    }
  }
  return { matchView, renderMatches, renderBlinds, load, showFinance, loadOperations };
}

export function startAdminPage({
  document,
  location,
  fetch,
  crypto,
  setInterval,
  clearInterval,
  addEventListener,
  confirm,
  prompt,
  factories,
}: AdminBootstrapContext) {
  const {
    createAdminRequests,
    createAdminSubmissions,
    createAdminRefresh,
    createAdminUi,
    createAdminLists,
    createAdminNavigation,
    createAdminMatchEvents,
    createAdminFields,
    createAdminMatchEditor,
    createAdminOperationEditor,
    createAdminOperationSubmissions,
    installAdminPolling,
  } = factories;

  ("use strict");
  const el = <K extends keyof AdminPageElements>(id: K): AdminPageElements[K] =>
      document.getElementById(id) as AdminPageElements[K],
    states = ["草稿", "报名中", "进行中", "已结束", "已取消／作废"];
  let tab = "matches",
    matches: AdminMatchListRow[] = [],
    blinds: AdminListRow[] = [],
    matchId = 0,
    blindId: unknown = 0,
    serverOffset = 0;
  const adminApiBase = location.pathname.replace(/\/+$/, "") + "/v1";
  const adminRequests = createAdminRequests({
    identity: () => ({ token: el("token").value, agent: el("agent").value }),
    send: (...args: [url: string, options: AdminRequestOptions]) => fetch(...args),
    onIdentityChange: resetAdminIdentity,
  });
  const adminSubmissions = createAdminSubmissions();
  const adminRefresh = createAdminRefresh({
    view: () => (tab === "operations" ? tab + ":" + el("operationKind").value : tab),
    scope: () => adminRequests.sync(),
    assertScope: (scope) => adminRequests.assertScope(scope),
    stale: () => adminRequests.stale(),
  });
  function resetAdminIdentity() {
    return pageNavigation.resetAdminIdentity();
  }

  async function api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
    return adminRequests.request<T>(adminApiBase + path, method, body);
  }
  const {
    notice,
    run,
    updateEditorControls,
    setEditorLoading,
    submitForm,
    editorRequest,
    viewRequest,
    button,
    cell,
  } = createAdminUi({ document, el, adminRequests, adminSubmissions, api, adminRefresh });

  const { matchView, renderMatches, renderBlinds, load, showFinance, loadOperations } =
    createAdminLists({
      state: {
        get matches() {
          return matches;
        },
        set matches(value) {
          matches = value as AdminMatchListRow[];
        },
        get blinds() {
          return blinds;
        },
        set blinds(value) {
          blinds = value as AdminListRow[];
        },
        get serverOffset() {
          return serverOffset;
        },
        set serverOffset(value) {
          serverOffset = value;
        },
        get blindEditorVersion() {
          return blindEditorVersion;
        },
        set blindEditorVersion(value) {
          blindEditorVersion = value;
        },
        get blindId() {
          return blindId;
        },
        set blindId(value) {
          blindId = value;
        },
        get tab() {
          return tab;
        },
        set tab(value) {
          tab = value;
        },
        get operationListVersion() {
          return operationListVersion;
        },
        set operationListVersion(value) {
          operationListVersion = value;
        },
        get operations() {
          return operations;
        },
        set operations(value) {
          operations = value as AdminListRow[];
        },
      },
      states,
      document,
      el,
      adminRequests,
      adminRefresh,
      viewRequest,
      api,
      button,
      cell,
      notice,
      confirm: (message) => confirm(message),
      prompt: (message) => prompt(message),
      openMatch: (row) => openMatch(row),
      openOperation: (row) => openOperation(row),
      openIssue: (row) => openIssue(row),
    });

  const pageNavigation = createAdminNavigation({
    state: {
      get tab() {
        return tab;
      },
      set tab(value) {
        tab = value;
      },
      get matches() {
        return matches;
      },
      set matches(value) {
        matches = value as AdminMatchListRow[];
      },
      get blinds() {
        return blinds;
      },
      set blinds(value) {
        blinds = value as AdminListRow[];
      },
      get matchId() {
        return matchId;
      },
      set matchId(value) {
        matchId = value;
      },
      get blindId() {
        return blindId;
      },
      set blindId(value) {
        blindId = value;
      },
      get serverOffset() {
        return serverOffset;
      },
      set serverOffset(value) {
        serverOffset = value;
      },
      get originalMatch() {
        return originalMatch;
      },
      set originalMatch(value) {
        originalMatch = value;
      },
      get operations() {
        return operations;
      },
      set operations(value) {
        operations = value as AdminListRow[];
      },
      get operationId() {
        return operationId;
      },
      set operationId(value) {
        operationId = value;
      },
      get originalOperation() {
        return originalOperation;
      },
      set originalOperation(value) {
        originalOperation = value;
      },
      get metadata() {
        return metadata;
      },
      set metadata(value) {
        metadata = value;
      },
      get issueRequest() {
        return issueRequest;
      },
      set issueRequest(value) {
        issueRequest = value;
      },
      get matchEditorVersion() {
        return matchEditorVersion;
      },
      set matchEditorVersion(value) {
        matchEditorVersion = value;
      },
      get blindEditorVersion() {
        return blindEditorVersion;
      },
      set blindEditorVersion(value) {
        blindEditorVersion = value;
      },
      get operationEditorVersion() {
        return operationEditorVersion;
      },
      set operationEditorVersion(value) {
        operationEditorVersion = value;
      },
      get metadataVersion() {
        return metadataVersion;
      },
      set metadataVersion(value) {
        metadataVersion = value;
      },
      get lastRefresh() {
        return lastRefresh;
      },
      set lastRefresh(value) {
        lastRefresh = value;
      },
    },
    adminRefresh,
    el,
    notice,
    run,
    load,
    loadOperations: () => loadOperations(),
    openOperation: () => openOperation(),
  });
  function switchTab(next: string) {
    return pageNavigation.switchTab(next);
  }
  el("matchesTab").onclick = () => switchTab("matches");
  el("blindsTab").onclick = () => switchTab("blinds");
  el("refresh").onclick = () => run(load);
  el("stateFilter").onchange = renderMatches;
  const matchEditorEvents = createAdminMatchEvents({
    state: {
      get blindEditorVersion() {
        return blindEditorVersion;
      },
      set blindEditorVersion(value) {
        blindEditorVersion = value;
      },
      get blindId() {
        return blindId;
      },
      set blindId(value) {
        blindId = value;
      },
      get matchEditorVersion() {
        return matchEditorVersion;
      },
      set matchEditorVersion(value) {
        matchEditorVersion = value;
      },
      get matchId() {
        return matchId;
      },
      get serverOffset() {
        return serverOffset;
      },
    },
    el,
    adminRequests,
    submitForm,
    editorRequest,
    run,
    openMatch: (row) => openMatch(row),
    readMatchFields: () => readMatchFields(),
    load,
  });
  el("newBlind").onclick = matchEditorEvents.newBlind;
  el("blindEditor").onsubmit = matchEditorEvents.submitBlind;
  el("newMatch").onclick = matchEditorEvents.newMatch;
  el("matchEditor").onsubmit = matchEditorEvents.submitMatch;
  el("closeBlind").onclick = matchEditorEvents.closeBlind;
  el("closeMatch").onclick = matchEditorEvents.closeMatch;
  notice("输入管理凭证和代理 ID 后点击刷新。");

  let originalMatch: Record<string, unknown> = {},
    operations: AdminListRow[] = [],
    operationId = 0,
    originalOperation: Record<string, unknown> = {},
    metadata: Record<AdminMetadataKind, readonly AdminMetadataOption[]> = {
      tickets: [],
      blinds: [],
      awards: [],
    };
  let matchEditorVersion = 0,
    blindEditorVersion = 0,
    operationEditorVersion = 0,
    metadataVersion = 0,
    operationListVersion = 0;

  const { localDate, inputField, buildMatchFields, mergeFields, cleanMatch } = createAdminFields({
    document,
    getMetadata: () => metadata,
  });

  const { fetchMetadata, openMatch, readMatchFields } = createAdminMatchEditor({
    state: {
      get metadata() {
        return metadata;
      },
      get metadataVersion() {
        return metadataVersion;
      },
      set metadataVersion(value) {
        metadataVersion = value;
      },
      get matchEditorVersion() {
        return matchEditorVersion;
      },
      set matchEditorVersion(value) {
        matchEditorVersion = value;
      },
      get matchId() {
        return matchId;
      },
      set matchId(value) {
        matchId = value;
      },
      get originalMatch() {
        return originalMatch;
      },
      set originalMatch(value) {
        originalMatch = value;
      },
    },
    adminRequests,
    api,
    el,
    setEditorLoading,
    buildMatchFields,
    mergeFields,
    cleanMatch,
  });

  const { openOperation, openIssue } = createAdminOperationEditor({
    state: {
      get operationEditorVersion() {
        return operationEditorVersion;
      },
      set operationEditorVersion(value) {
        operationEditorVersion = value;
      },
      get operationId() {
        return operationId;
      },
      set operationId(value) {
        operationId = value;
      },
      get originalOperation() {
        return originalOperation;
      },
      set originalOperation(value) {
        originalOperation = value;
      },
      get issueRequest() {
        return issueRequest;
      },
      set issueRequest(value) {
        issueRequest = value;
      },
    },
    adminRequests,
    el,
    setEditorLoading,
    document,
    inputField,
    fetchMetadata,
    buildMatchFields,
    getRandomValues: (array) => crypto.getRandomValues(array),
  });
  const { saveOperation, submitOperation } = createAdminOperationSubmissions({
    state: {
      get operationEditorVersion() {
        return operationEditorVersion;
      },
      get operationId() {
        return operationId;
      },
      get issueRequest() {
        return issueRequest;
      },
      set issueRequest(value) {
        issueRequest = value;
      },
    },
    adminRequests,
    el,
    submitForm,
    mergeFields,
    cleanMatch,
    editorRequest,
    loadOperations,
    notice,
  });
  el("operationEditor").onsubmit = saveOperation;
  el("operationsTab").onclick = () => switchTab("operations");
  el("operationKind").onchange = pageNavigation.changeOperationKind;
  el("newOperation").onclick = pageNavigation.newOperation;
  el("closeOperation").onclick = pageNavigation.closeOperation;
  el("showArchived").onchange = renderMatches;
  el("pendingOnly").onchange = renderMatches;
  let issueRequest: AdminIssueRequest | null = null;

  el("operationEditor").onsubmit = submitOperation;
  el("closeOperation").addEventListener("click", () => (issueRequest = null));
  el("newOperation").addEventListener("click", () => (issueRequest = null));
  el("operationKind").addEventListener("change", () => (issueRequest = null));
  let lastRefresh = 0;
  const pageTimer = installAdminPolling({
    state: {
      get tab() {
        return tab;
      },
      get lastRefresh() {
        return lastRefresh;
      },
      set lastRefresh(value) {
        lastRefresh = value;
      },
      get matches() {
        return matches;
      },
      set matches(value) {
        matches = value as AdminMatchListRow[];
      },
      get serverOffset() {
        return serverOffset;
      },
      set serverOffset(value) {
        serverOffset = value;
      },
    },
    document,
    el,
    adminRequests,
    adminRefresh,
    renderMatches,
    run,
    viewRequest,
    setInterval: (work, delay) => setInterval(work, delay),
    clearInterval: (timer) => clearInterval(timer),
    addEventListener: (...args) => addEventListener(...args),
  });

  for (const id of ["token", "agent"] as const)
    for (const event of ["input", "change"])
      el(id).addEventListener(event, () => adminRequests.sync());
  addEventListener("pagehide", () => adminRequests.dispose(), { once: true });

  return { api, adminRequests, adminSubmissions, adminRefresh, pageTimer };
}
