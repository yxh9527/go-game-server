import vm from "node:vm";
import { adminPage } from "./legacy-match-ui/admin-page";
import type {
  AdminRequestOptions,
  AdminResponse,
  AdminRequestsOptions,
} from "./legacy-match-ui/admin-client-types";
import type { startAdminPage } from "./legacy-match-ui/admin-forms";

type Handler = (event: { preventDefault(): void }) => unknown;
export class AdminBrowserElement {
  children: AdminBrowserElement[] = [];
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  listeners = new Map<string, Handler[]>();
  classes = new Set<string>();
  textContent = "";
  type = "";
  checked = false;
  disabled = false;
  min = "";
  step = "";
  private currentValue = "";
  onclick: Handler | null = null;
  onchange: Handler | null = null;
  onsubmit: Handler | null = null;
  readonly classList = {
    add: (name: string) => {
      this.classes.add(name);
    },
    remove: (name: string) => {
      this.classes.delete(name);
    },
    toggle: (name: string, force: boolean) => {
      if (force) this.classes.add(name);
      else this.classes.delete(name);
    },
  };
  readonly tagName: string;
  constructor(tagName: string) {
    this.tagName = tagName;
  }
  set value(value: unknown) {
    this.currentValue = String(value);
  }
  get value(): string {
    return this.currentValue;
  }
  append(...children: AdminBrowserElement[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: AdminBrowserElement[]) {
    this.children = [...children];
  }
  getAttribute(name: string) {
    return this.attributes.get(name);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  addEventListener(type: string, handler: Handler) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(handler);
    this.listeners.set(type, listeners);
  }
  querySelectorAll(selector: string): AdminBrowserElement[] {
    return this.children.flatMap((child) => [
      ...((
        selector === "[data-field]"
          ? child.dataset.field
          : selector === 'button[type="submit"]' &&
            child.tagName === "button" &&
            child.type === "submit"
      )
        ? [child]
        : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  async dispatch(type: "click" | "change" | "input" | "submit") {
    let prevented = false;
    const event = {
      preventDefault() {
        prevented = true;
      },
    };
    const handler =
      type === "click"
        ? this.onclick
        : type === "change"
          ? this.onchange
          : type === "submit"
            ? this.onsubmit
            : null;
    const result = handler?.(event);
    for (const listener of this.listeners.get(type) || []) listener(event);
    await result;
    return prevented;
  }
}

/** Executes the actual generated page with only its used DOM capabilities.
 * No real browser, network, money authority, or production configuration. */
export function adminBrowser({
  pathname = "/admin",
  token = "platform-test",
  agent = "7",
  send,
}: {
  pathname?: string;
  token?: string;
  agent?: string;
  send?: AdminRequestsOptions["send"];
} = {}) {
  const elements = new Map<string, AdminBrowserElement>();
  for (const match of adminPage.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\bid="([^"]+)"[^>]*>/gi)) {
    const node = new AdminBrowserElement(match[1]);
    const type = /\btype="([^"]+)"/.exec(match[0]);
    if (type) node.type = type[1];
    const classes = /\bclass="([^"]+)"/.exec(match[0]);
    for (const name of classes?.[1].split(/\s+/) || []) node.classes.add(name);
    elements.set(match[2], node);
  }
  const element = (id: string) => {
    const found = elements.get(id);
    if (!found) throw Error("Missing actual page element: " + id);
    return found;
  };
  element("token").value = token;
  element("agent").value = agent;
  element("operationKind").value = "schedules";
  for (const id of ["matchEditor", "blindEditor", "operationEditor"]) {
    const button = new AdminBrowserElement("button");
    button.type = "submit";
    element(id).append(button);
  }
  const document = {
    hidden: false,
    getElementById: (id: string) => elements.get(id) || null,
    createElement: (tag: string) => new AdminBrowserElement(tag),
    createTextNode: (text: string) => {
      const node = new AdminBrowserElement("#text");
      node.textContent = text;
      return node;
    },
  };
  const requests: { url: string; options: AdminRequestOptions }[] = [],
    timers = new Map<number, () => void>(),
    pageEvents = new Map<string, { work: () => void; once: boolean }[]>();
  let transport =
      send ||
      (async (): Promise<AdminResponse> => ({
        ok: true,
        json: async () => ({ code: 0, data: [] }),
      })),
    sequence = 0;
  const context = vm.createContext({
    document,
    location: { pathname, search: "?token=must-not-leak" },
    AbortController,
    structuredClone,
    setTimeout,
    clearTimeout,
    // tsx/esbuild may inject __name into function.toString() output.
    __name(target: unknown) {
      return target;
    },
    fetch: (url: string, options: AdminRequestOptions) => {
      requests.push({ url, options });
      return transport(url, options);
    },
    crypto: {
      getRandomValues(array: Uint8Array) {
        for (let index = 0; index < array.length; index++) array[index] = index + 1;
        return array;
      },
    },
    setInterval(work: () => void, _delay: number) {
      const id = ++sequence;
      timers.set(id, work);
      return id;
    },
    clearInterval(id: number) {
      timers.delete(id);
    },
    addEventListener(type: string, work: () => void, options?: { once?: boolean }) {
      const events = pageEvents.get(type) || [];
      events.push({ work, once: !!options?.once });
      pageEvents.set(type, events);
    },
    confirm: () => true,
    prompt: () => null,
  });
  const script = adminPage.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw Error("Missing page script");
  const app = vm.runInContext(script, context) as ReturnType<typeof startAdminPage>;
  function pagehide() {
    for (const event of pageEvents.get("pagehide") || []) event.work();
    pageEvents.set(
      "pagehide",
      (pageEvents.get("pagehide") || []).filter((event) => !event.once),
    );
  }
  return {
    app,
    element,
    elements,
    document,
    requests,
    timers,
    pageEvents,
    context,
    script,
    pagehide,
    setTransport(next: NonNullable<AdminRequestsOptions["send"]>) {
      transport = next;
    },
    tick() {
      for (const work of timers.values()) work();
    },
  };
}
