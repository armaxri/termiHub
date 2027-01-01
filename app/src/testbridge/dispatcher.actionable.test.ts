/**
 * A bridge click acts like a user's (#6149): it waits briefly for the
 * target, then refuses a control a user could not click — disabled,
 * aria-disabled, inert, without a size, or covered at its centre — and names
 * the reason. `force: true` skips the checks, for a test that clicks an
 * aria-disabled control on purpose (an invalid form's Save shows its reasons,
 * #5917). `type` needs an editable element that takes the focus.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { dispatchCommand, type BridgeDeps } from "./dispatcher";

function setup(html: string): { deps: BridgeDeps; container: HTMLElement } {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  const deps: BridgeDeps = {
    root: container,
    readTerminal: () => undefined,
    scrollTerminal: () => false,
    getTerminalViewport: () => undefined,
    getActiveTabId: () => undefined,
    getState: () => ({}),
    sendTerminalInput: async () => false,
    resizeWindow: async () => {},
    screenshot: async () => "data:image/png;base64,AAAA",
    emitEvent: async () => {},
    actionTimeoutMs: 60,
  };
  return { deps, container };
}

const RECT = { left: 10, top: 10, width: 80, height: 20, right: 90, bottom: 30, x: 10, y: 10 };

/** Give `el` a box, and make `hit` the element at every point (a real layout). */
function layout(el: Element, hit: () => Element | null, rect = RECT): void {
  el.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect }) as DOMRect;
  document.elementFromPoint = vi.fn(hit);
}

const clickOf = (testId: string, force?: boolean) =>
  force === undefined
    ? ({ action: "click", testId } as const)
    : ({ action: "click", testId, force } as const);

describe("bridge click refuses what a user could not click (#6149)", () => {
  const original = document.elementFromPoint;
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.elementFromPoint = original;
  });

  it.each([
    [`<button data-testid="go" disabled>Go</button>`, "disabled"],
    [`<button data-testid="go" aria-disabled="true">Go</button>`, "aria-disabled"],
    [`<div inert><button data-testid="go">Go</button></div>`, "inert"],
    [`<fieldset disabled><button data-testid="go">Go</button></fieldset>`, "disabled"],
  ])("refuses %s and names the reason", async (html, reason) => {
    const { deps, container } = setup(html);
    const handler = vi.fn();
    container.querySelector("button")!.addEventListener("click", handler);
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain(reason);
    expect(res.error).toContain('data-testid="go"');
    expect(handler).not.toHaveBeenCalled();
  });

  it("clicks an aria-disabled control when the test forces it", async () => {
    const { deps, container } = setup(`<button data-testid="go" aria-disabled="true">Go</button>`);
    const handler = vi.fn();
    container.querySelector("button")!.addEventListener("click", handler);
    const res = await dispatchCommand(clickOf("go", true), deps);
    expect(res).toEqual({ ok: true, action: "click" });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("refuses a control covered at its centre, naming what covers it", async () => {
    const { deps, container } = setup(
      `<button data-testid="go">Go</button><div data-testid="scrim" class="scrim"></div>`
    );
    const handler = vi.fn();
    const btn = container.querySelector("button")!;
    btn.addEventListener("click", handler);
    const scrim = container.querySelector(".scrim")!;
    layout(btn, () => scrim);
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("covered");
    expect(res.error).toContain("scrim");
    expect(handler).not.toHaveBeenCalled();
  });

  it("scrolls a control hidden under a scroll container's edge into view, then clicks it (#6218)", async () => {
    const { deps, container } = setup(
      `<div class="form"><button data-testid="go">Go</button></div>` +
        `<div data-testid="actions" class="actions"></div>`
    );
    const btn = container.querySelector("button")!;
    const actions = container.querySelector(".actions")!;
    const handler = vi.fn();
    btn.addEventListener("click", handler);
    // Below the form's visible part, the action bar is what is at its centre…
    let scrolled = false;
    layout(btn, () => (scrolled ? btn : actions));
    // …until the form scrolls it into view, as a user would.
    btn.scrollIntoView = vi.fn(() => {
      scrolled = true;
    });
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res).toEqual({ ok: true, action: "click" });
    expect(btn.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("still refuses a control a scroll does not uncover", async () => {
    const { deps, container } = setup(
      `<button data-testid="go">Go</button><div data-testid="scrim" class="scrim"></div>`
    );
    const btn = container.querySelector("button")!;
    const scrim = container.querySelector(".scrim")!;
    layout(btn, () => scrim);
    btn.scrollIntoView = vi.fn();
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/covered at its centre \(50,20\) by data-testid="scrim"/);
  });

  it("reveals a control shown only while its row is hovered, then clears the hover (#6256)", async () => {
    const { deps, container } = setup(
      `<div class="row"><span class="name">Row</span>` +
        `<button data-testid="edit">Edit</button></div>`
    );
    const btn = container.querySelector("button")!;
    const name = container.querySelector(".name")!;
    const handler = vi.fn();
    btn.addEventListener("click", handler);
    // `pointer-events: none` until the row is hovered: the name is what is hit…
    layout(btn, () => (btn.closest("[data-testbridge-hover]") ? btn : name));
    const res = await dispatchCommand(clickOf("edit"), deps);
    // …and a forced hover of the row, like the pointer moving onto it, uncovers it.
    expect(res).toEqual({ ok: true, action: "click" });
    expect(handler).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-testbridge-hover]")).toBeNull();
    expect(document.getElementById("testbridge-forced-hover")).toBeNull();
  });

  it("reveals a control that has no size until its row is hovered (#6256)", async () => {
    const { deps, container } = setup(
      `<div class="row"><button data-testid="go">Go</button></div>`
    );
    const btn = container.querySelector("button")!;
    const handler = vi.fn();
    btn.addEventListener("click", handler);
    btn.getBoundingClientRect = () => {
      const r = btn.closest("[data-testbridge-hover]") ? RECT : { ...RECT, width: 0, height: 0 };
      return { ...r, toJSON: () => r } as DOMRect;
    };
    document.elementFromPoint = vi.fn(() => btn);
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res).toEqual({ ok: true, action: "click" });
    expect(handler).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-testbridge-hover]")).toBeNull();
  });

  it("leaves a hover the test forced itself in place", async () => {
    const { deps, container } = setup(
      `<button data-testid="go">Go</button><div data-testid="scrim" class="scrim"></div>`
    );
    const btn = container.querySelector("button")!;
    layout(btn, () => container.querySelector(".scrim"));
    const own = document.createElement("style");
    own.id = "testbridge-forced-hover";
    document.head.append(own);
    try {
      const res = await dispatchCommand(clickOf("go"), deps);
      expect(res.ok).toBe(false);
      expect(document.getElementById("testbridge-forced-hover")).toBe(own);
    } finally {
      own.remove();
    }
  });

  it("closes a toast lying over the control, then clicks it (#6256)", async () => {
    const { deps, container } = setup(
      `<button data-testid="go">Go</button>` +
        `<ol><li data-sonner-toast><span class="msg">Closed 1 tab</span>` +
        `<button data-close-button>x</button></li></ol>`
    );
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="go"]')!;
    const toast = container.querySelector("li")!;
    const handler = vi.fn();
    btn.addEventListener("click", handler);
    toast.querySelector("[data-close-button]")!.addEventListener("click", () => toast.remove());
    layout(btn, () => (toast.isConnected ? toast.querySelector(".msg") : btn));
    const res = await dispatchCommand(clickOf("go"), { ...deps, actionTimeoutMs: 1000 });
    expect(res).toEqual({ ok: true, action: "click" });
    expect(toast.isConnected).toBe(false);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("dismisses a toast without a close button through the toast hub (#6277)", async () => {
    const { deps, container } = setup(
      `<button data-testid="go">Go</button>` +
        `<ol><li data-sonner-toast><span class="msg">Copying big.bin…</span></li></ol>`
    );
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="go"]')!;
    const toast = container.querySelector("li")!;
    const handler = vi.fn();
    btn.addEventListener("click", handler);
    const dismissToasts = vi.fn(() => toast.remove());
    layout(btn, () => (toast.isConnected ? toast.querySelector(".msg") : btn));
    const res = await dispatchCommand(clickOf("go"), {
      ...deps,
      dismissToasts,
      actionTimeoutMs: 1000,
    });
    expect(res).toEqual({ ok: true, action: "click" });
    expect(dismissToasts).toHaveBeenCalled();
    expect(handler).toHaveBeenCalledOnce();
  });

  it("waits out a toast sliding over a control of the toast stack, never dismissing the stack (#10012)", async () => {
    const { deps, container } = setup(
      `<div data-testid="toast-region">` +
        `<ol data-sonner-toaster><li data-sonner-toast><span class="msg">Downloading…</span></li></ol>` +
        `<div data-testid="toast-more"><button data-testid="go">Dismiss all</button></div>` +
        `</div>`
    );
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="go"]')!;
    const toast = container.querySelector("li")!;
    const handler = vi.fn();
    btn.addEventListener("click", handler);
    const dismissToasts = vi.fn();
    // The toast covers the row for its first few probes, then settles off it.
    let probes = 0;
    layout(btn, () => (++probes <= 3 ? toast.querySelector(".msg") : btn));
    const res = await dispatchCommand(clickOf("go"), {
      ...deps,
      dismissToasts,
      actionTimeoutMs: 1000,
    });
    expect(res).toEqual({ ok: true, action: "click" });
    expect(dismissToasts).not.toHaveBeenCalled();
    expect(toast.isConnected).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("names the toast over a stack control that never settles instead of dismissing it (#10012)", async () => {
    const { deps, container } = setup(
      `<ol data-sonner-toaster>` +
        `<li data-sonner-toast><button data-testid="go">Hide</button></li>` +
        `<li data-sonner-toast class="front"><span class="msg">Saved</span>` +
        `<button data-close-button>x</button></li></ol>`
    );
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="go"]')!;
    const front = container.querySelector(".front")!;
    const close = vi.fn();
    front.querySelector("[data-close-button]")!.addEventListener("click", close);
    const dismissToasts = vi.fn();
    layout(btn, () => front.querySelector(".msg"));
    const res = await dispatchCommand(clickOf("go"), { ...deps, dismissToasts });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("covered");
    expect(close).not.toHaveBeenCalled();
    expect(dismissToasts).not.toHaveBeenCalled();
  });

  it("closes a tooltip left open over the control, then clicks it (#6260)", async () => {
    const { deps, container } = setup(
      `<button data-testid="go">Go</button>` +
        `<div class="ui-tooltip__content"><span class="tip">History</span></div>`
    );
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="go"]')!;
    const tooltip = container.querySelector(".ui-tooltip__content")!;
    // A Radix tooltip closes on the event `closeOpenTooltips` dispatches.
    const onOpen = () => tooltip.remove();
    document.addEventListener("tooltip.open", onOpen);
    const handler = vi.fn();
    btn.addEventListener("click", handler);
    layout(btn, () => (tooltip.isConnected ? tooltip.querySelector(".tip") : btn));
    try {
      const res = await dispatchCommand(clickOf("go"), { ...deps, actionTimeoutMs: 1000 });
      expect(res).toEqual({ ok: true, action: "click" });
    } finally {
      document.removeEventListener("tooltip.open", onOpen);
    }
    expect(tooltip.isConnected).toBe(false);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("probes a tab's upper half when its centre hits its own scroll container (#6260)", async () => {
    const { deps, container } = setup(
      `<div class="tab-bar"><button data-testid="tab">Tab</button></div>`
    );
    const bar = container.querySelector<HTMLElement>(".tab-bar")!;
    const tab = container.querySelector("button")!;
    Object.defineProperty(bar, "scrollWidth", { value: 4000, configurable: true });
    Object.defineProperty(bar, "clientWidth", { value: 960, configurable: true });
    tab.scrollIntoView = vi.fn();
    const handler = vi.fn();
    tab.addEventListener("click", handler);
    // WebKitGTK: the overlay scrollbar's hit area covers the tab's lower half.
    tab.getBoundingClientRect = () => ({ ...RECT, toJSON: () => RECT }) as DOMRect;
    document.elementFromPoint = vi.fn((_x: number, y: number) => (y >= 20 ? bar : tab));
    const res = await dispatchCommand(clickOf("tab"), deps);
    expect(res).toEqual({ ok: true, action: "click" });
    expect(document.elementFromPoint).toHaveBeenLastCalledWith(50, 15);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("names its own scroll container when the upper probe is covered too (#6260)", async () => {
    const { deps, container } = setup(
      `<div class="tab-bar"><button data-testid="tab">Tab</button></div>`
    );
    const bar = container.querySelector<HTMLElement>(".tab-bar")!;
    const tab = container.querySelector("button")!;
    Object.defineProperty(bar, "scrollWidth", { value: 4000, configurable: true });
    Object.defineProperty(bar, "clientWidth", { value: 960, configurable: true });
    tab.scrollIntoView = vi.fn();
    layout(tab, () => bar);
    const res = await dispatchCommand(clickOf("tab"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("(it hit its own scroll container)");
  });

  it("lists the open modals in a cover error (#6260)", async () => {
    const { deps, container } = setup(
      `<div class="ui-modal" data-testid="decision"><button data-testid="go">Go</button></div>` +
        `<div class="ui-modal" data-testid="other" data-covered></div>` +
        `<div data-testid="decision-overlay" class="overlay"></div>`
    );
    const btn = container.querySelector("button")!;
    btn.scrollIntoView = vi.fn();
    layout(btn, () => container.querySelector(".overlay"));
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain(
      'open modals (oldest first): data-testid="decision" [0,0 0x0], ' +
        'data-testid="other" data-covered [0,0 0x0]'
    );
  });

  it("says when the target lies outside its own dialog (#6260)", async () => {
    const { deps, container } = setup(
      `<div class="ui-modal" data-testid="decision"><button data-testid="go">Go</button></div>` +
        `<div data-testid="decision-overlay" class="overlay"></div>`
    );
    const modal = container.querySelector<HTMLElement>(".ui-modal")!;
    const modalRect = { left: 300, top: 200, width: 420, height: 220, right: 720, bottom: 420 };
    modal.getBoundingClientRect = () =>
      ({ ...modalRect, x: 300, y: 200, toJSON: () => modalRect }) as DOMRect;
    const btn = container.querySelector("button")!;
    btn.scrollIntoView = vi.fn();
    layout(btn, () => container.querySelector(".overlay"), {
      left: 237,
      top: 390,
      width: 68,
      height: 32,
      right: 305,
      bottom: 422,
      x: 237,
      y: 390,
    });
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain(
      'target lies outside its dialog data-testid="decision" [300,200 420x220]'
    );
  });

  it("does not flag a target inside its dialog (#6260)", async () => {
    const { deps, container } = setup(
      `<div class="ui-modal" data-testid="decision"><button data-testid="go">Go</button></div>` +
        `<div data-testid="decision-overlay" class="overlay"></div>`
    );
    const modal = container.querySelector<HTMLElement>(".ui-modal")!;
    const modalRect = { left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400 };
    modal.getBoundingClientRect = () =>
      ({ ...modalRect, x: 0, y: 0, toJSON: () => modalRect }) as DOMRect;
    const btn = container.querySelector("button")!;
    btn.scrollIntoView = vi.fn();
    layout(btn, () => container.querySelector(".overlay"));
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).not.toContain("outside its dialog");
  });

  it("accepts a hit on the target's own content or its label", async () => {
    const { deps, container } = setup(
      `<button data-testid="go"><svg class="icon"></svg>Go</button>` +
        `<label><input type="checkbox" data-testid="box" /> Box</label>`
    );
    const btn = container.querySelector("button")!;
    layout(btn, () => container.querySelector(".icon"));
    expect((await dispatchCommand(clickOf("go"), deps)).ok).toBe(true);
    const box = container.querySelector("input")!;
    layout(box, () => container.querySelector("label"));
    expect((await dispatchCommand(clickOf("box"), deps)).ok).toBe(true);
  });

  it("refuses a control with no size where there is a layout", async () => {
    const { deps, container } = setup(`<button data-testid="go">Go</button>`);
    const btn = container.querySelector("button")!;
    layout(btn, () => btn, { ...RECT, width: 0, height: 0, right: 10, bottom: 10 });
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("no size");
  });

  it("waits for a control that becomes clickable within the poll", async () => {
    const { deps, container } = setup(`<button data-testid="go" aria-disabled="true">Go</button>`);
    const btn = container.querySelector("button")!;
    const handler = vi.fn();
    btn.addEventListener("click", handler);
    setTimeout(() => btn.removeAttribute("aria-disabled"), 15);
    const res = await dispatchCommand(clickOf("go"), { ...deps, actionTimeoutMs: 1000 });
    expect(res.ok).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("waits for a control that mounts within the poll", async () => {
    const { deps, container } = setup(`<div></div>`);
    setTimeout(() => {
      container.innerHTML = `<button data-testid="go">Go</button>`;
    }, 15);
    const res = await dispatchCommand(clickOf("go"), { ...deps, actionTimeoutMs: 1000 });
    expect(res.ok).toBe(true);
  });

  it("still fails, with the reason, when the target never appears", async () => {
    const { deps } = setup(`<div></div>`);
    const res = await dispatchCommand(clickOf("go"), deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('no element with data-testid="go"');
  });

  it("applies the same checks to doubleClick, and its force", async () => {
    const { deps, container } = setup(`<button data-testid="go" disabled>Go</button>`);
    const handler = vi.fn();
    container.querySelector("button")!.addEventListener("dblclick", handler);
    const refused = await dispatchCommand({ action: "doubleClick", testId: "go" }, deps);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("disabled");
    const forced = await dispatchCommand(
      { action: "doubleClick", testId: "go", force: true },
      deps
    );
    expect(forced.ok).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe("bridge type needs an editable element that takes the focus (#6149)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("focuses the field before it types", async () => {
    const { deps, container } = setup(`<input data-testid="name" />`);
    const input = container.querySelector("input")!;
    const res = await dispatchCommand({ action: "type", testId: "name", text: "hub" }, deps);
    expect(res.ok).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("hub");
  });

  it.each([
    [`<input data-testid="name" disabled />`, "disabled"],
    [`<input data-testid="name" readonly />`, "read-only"],
    [`<div inert><input data-testid="name" /></div>`, "inert"],
  ])("refuses %s", async (html, reason) => {
    const { deps, container } = setup(html);
    const input = container.querySelector("input")!;
    const res = await dispatchCommand({ action: "type", testId: "name", text: "x" }, deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain(reason);
    expect(input.value).toBe("");
  });

  it("types into a contenteditable element", async () => {
    const { deps, container } = setup(`<div data-testid="note" contenteditable="true"></div>`);
    const div = container.querySelector("div")!;
    const observed: string[] = [];
    div.addEventListener("input", () => observed.push(div.textContent ?? ""));
    const res = await dispatchCommand({ action: "type", testId: "note", text: "hi" }, deps);
    expect(res.ok).toBe(true);
    expect(div.textContent).toBe("hi");
    expect(observed).toEqual(["hi"]);
  });

  it("still refuses an element that is not editable", async () => {
    const { deps } = setup(`<div data-testid="name"></div>`);
    const res = await dispatchCommand({ action: "type", testId: "name", text: "x" }, deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("not editable");
  });
});
