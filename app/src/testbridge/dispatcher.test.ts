import { describe, it, expect, beforeEach, vi } from "vitest";
import { dispatchCommand, type BridgeDeps } from "./dispatcher";

/** Build a DOM fixture and matching deps for the dispatcher under test. */
function setup(
  html: string,
  overrides: Partial<BridgeDeps> = {}
): { deps: BridgeDeps; container: HTMLElement } {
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
    ...overrides,
  };
  return { deps, container };
}

describe("dispatchCommand", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  describe("exists", () => {
    it("returns true when the element is present", async () => {
      const { deps } = setup(`<button data-testid="save">Save</button>`);
      const res = await dispatchCommand({ action: "exists", testId: "save" }, deps);
      expect(res).toEqual({ ok: true, action: "exists", value: true });
    });

    it("returns false when the element is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "exists", testId: "missing" }, deps);
      expect(res).toEqual({ ok: true, action: "exists", value: false });
    });
  });

  describe("getText", () => {
    it("returns the element's text content", async () => {
      const { deps } = setup(`<div data-testid="status">Connected</div>`);
      const res = await dispatchCommand({ action: "getText", testId: "status" }, deps);
      expect(res).toEqual({ ok: true, action: "getText", value: "Connected" });
    });

    it("fails when the element is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "getText", testId: "status" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("status");
    });
  });

  describe("getAttribute", () => {
    it("returns the requested attribute", async () => {
      const { deps } = setup(`<input data-testid="host" value="example.com" />`);
      const res = await dispatchCommand(
        { action: "getAttribute", testId: "host", attribute: "value" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "getAttribute", value: "example.com" });
    });

    it("returns null value when the attribute is missing", async () => {
      const { deps } = setup(`<div data-testid="x"></div>`);
      const res = await dispatchCommand(
        { action: "getAttribute", testId: "x", attribute: "title" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "getAttribute", value: null });
    });
  });

  describe("getValue", () => {
    it("returns the live value of a controlled input, not the attribute", async () => {
      const { deps, container } = setup(`<input data-testid="port" value="22" />`);
      // Simulate a React-controlled input: the DOM *property* diverges from the
      // markup attribute, which is exactly what `getAttribute` cannot observe.
      (container.querySelector("input") as HTMLInputElement).value = "2222";
      const res = await dispatchCommand({ action: "getValue", testId: "port" }, deps);
      expect(res).toEqual({ ok: true, action: "getValue", value: "2222" });
    });

    it("returns a select's current value", async () => {
      const { deps } = setup(`<select data-testid="lock">
        <option value="never">Never</option>
        <option value="5m" selected>5 minutes</option>
      </select>`);
      const res = await dispatchCommand({ action: "getValue", testId: "lock" }, deps);
      expect(res).toEqual({ ok: true, action: "getValue", value: "5m" });
    });

    it("returns a textarea's value", async () => {
      const { deps } = setup(`<textarea data-testid="notes">hello</textarea>`);
      const res = await dispatchCommand({ action: "getValue", testId: "notes" }, deps);
      expect(res).toEqual({ ok: true, action: "getValue", value: "hello" });
    });

    it("fails on a non-value element", async () => {
      const { deps } = setup(`<div data-testid="status">x</div>`);
      const res = await dispatchCommand({ action: "getValue", testId: "status" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/value/i);
    });

    it("fails when the element is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "getValue", testId: "ghost" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("ghost");
    });
  });

  describe("getFocused", () => {
    it("returns the focused element's testid and tag", async () => {
      const { deps, container } = setup(`<button data-testid="ctl">x</button>`);
      (container.querySelector("button") as HTMLButtonElement).focus();
      const res = await dispatchCommand({ action: "getFocused" }, deps);
      expect(res).toEqual({
        ok: true,
        action: "getFocused",
        value: { testId: "ctl", tag: "button" },
      });
    });

    it("returns a null testid when the focus is on the body", async () => {
      const { deps } = setup(`<button data-testid="ctl">x</button>`);
      (document.activeElement as HTMLElement | null)?.blur();
      const res = await dispatchCommand({ action: "getFocused" }, deps);
      expect(res).toEqual({ ok: true, action: "getFocused", value: { testId: null, tag: "body" } });
    });
  });

  describe("getComputedStyle", () => {
    it("reads a computed property of an element by testId", async () => {
      const { deps, container } = setup(`<div data-testid="handle"></div>`);
      (container.querySelector("div") as HTMLElement).style.cursor = "col-resize";
      const res = await dispatchCommand(
        { action: "getComputedStyle", testId: "handle", property: "cursor" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "getComputedStyle", value: "col-resize" });
    });

    it("reads a custom property from the document root when testId is omitted", async () => {
      const { deps } = setup(`<div></div>`);
      document.documentElement.style.setProperty("--bg-primary", "#123456");
      try {
        const res = await dispatchCommand(
          { action: "getComputedStyle", property: "--bg-primary" },
          deps
        );
        expect(res).toEqual({ ok: true, action: "getComputedStyle", value: "#123456" });
      } finally {
        document.documentElement.style.removeProperty("--bg-primary");
      }
    });

    it("fails when the element is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand(
        { action: "getComputedStyle", testId: "ghost", property: "cursor" },
        deps
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("ghost");
    });
  });

  describe("scrollIntoView", () => {
    it("scrolls the element into view with the nearest alignment (#5857)", async () => {
      const { deps, container } = setup(`<section data-testid="group">Command marks</section>`);
      const el = container.querySelector("section") as HTMLElement;
      const scroll = vi.fn();
      el.scrollIntoView = scroll;
      const res = await dispatchCommand({ action: "scrollIntoView", testId: "group" }, deps);
      expect(res).toEqual({ ok: true, action: "scrollIntoView" });
      expect(scroll).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    });

    it("fails for a missing element", async () => {
      const { deps } = setup(`<div></div>`, { actionTimeoutMs: 60 });
      const res = await dispatchCommand({ action: "scrollIntoView", testId: "ghost" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("ghost");
    });

    it("waits for an element that mounts after the command arrives (#6353)", async () => {
      // A harness that saw a new row in a store region asks before React has
      // committed it — the nightly reran on `persistent-start-<id>` for this.
      const { deps, container } = setup(`<div></div>`, { actionTimeoutMs: 1000 });
      const scroll = vi.fn();
      setTimeout(() => {
        const button = document.createElement("button");
        button.dataset.testid = "late";
        button.scrollIntoView = scroll;
        container.appendChild(button);
      }, 50);
      const res = await dispatchCommand({ action: "scrollIntoView", testId: "late" }, deps);
      expect(res).toEqual({ ok: true, action: "scrollIntoView" });
      expect(scroll).toHaveBeenCalledOnce();
    });
  });

  describe("measureElement", () => {
    /** Give an element a fake box and scroll/client widths (jsdom lays out nothing). */
    function fakeBox(el: Element, width: number, scrollWidth = width): void {
      el.getBoundingClientRect = () =>
        ({ x: 1, y: 2, width, height: width ? 10 : 0 }) as unknown as DOMRect;
      Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
      Object.defineProperty(el, "clientWidth", { configurable: true, value: width });
    }

    it("reports the box, overflow, title and text of an element", async () => {
      const { deps, container } = setup(`<nav data-testid="bar" title="/a/b/c">/ a b c</nav>`);
      fakeBox(container.querySelector("nav") as Element, 100, 140);
      const res = await dispatchCommand({ action: "measureElement", testId: "bar" }, deps);
      expect(res).toMatchObject({
        ok: true,
        value: {
          rect: { x: 1, y: 2, width: 100, height: 10 },
          scrollWidth: 140,
          clientWidth: 100,
          title: "/a/b/c",
          text: "/ a b c",
        },
      });
      expect((res.value as { items?: unknown }).items).toBeUndefined();
    });

    it("lists buttons with their visibility and overflow", async () => {
      const { deps, container } = setup(
        `<div data-testid="row"><button data-testid="up" aria-label="Up"></button>` +
          `<span role="button" data-testid="more">More</span>` +
          `<button data-testid="gone" style="display:none"></button></div>`
      );
      fakeBox(container.querySelector('[data-testid="up"]') as Element, 20);
      fakeBox(container.querySelector('[data-testid="more"]') as Element, 20, 30);
      fakeBox(container.querySelector('[data-testid="gone"]') as Element, 0);
      const res = await dispatchCommand(
        { action: "measureElement", testId: "row", descendants: "buttons" },
        deps
      );
      const items = (res.value as { items: Array<Record<string, unknown>> }).items;
      expect(items.map((i) => [i.testId, i.label, i.visible, i.overflows])).toEqual([
        ["up", "Up", true, false],
        ["more", null, true, true],
        ["gone", null, false, false],
      ]);
    });

    it("lists only elements with their own text for descendants: text", async () => {
      const { deps } = setup(
        `<nav data-testid="bar"><span><b>home</b></span><span> </span><i>leaf</i></nav>`
      );
      const res = await dispatchCommand(
        { action: "measureElement", testId: "bar", descendants: "text" },
        deps
      );
      const items = (res.value as { items: Array<{ text: string }> }).items;
      expect(items.map((i) => i.text)).toEqual(["home", "leaf"]);
    });

    it("reports each text item's computed text-overflow (#5623)", async () => {
      const { deps } = setup(
        `<ul data-testid="list"><li style="text-overflow:ellipsis;overflow:hidden">long</li>` +
          `<li>plain</li></ul>`
      );
      const res = await dispatchCommand(
        { action: "measureElement", testId: "list", descendants: "text" },
        deps
      );
      const items = (res.value as { items: Array<{ text: string; textOverflow: string }> }).items;
      expect(items.map((i) => [i.text, i.textOverflow])).toEqual([
        ["long", "ellipsis"],
        ["plain", "clip"],
      ]);
    });

    it("reports each button's computed background, so a primary reads as filled (#6691)", async () => {
      // A toast action's testId sits on its label span; the fill is the button's.
      const { deps } = setup(
        `<div data-testid="toast"><button style="background-color: rgb(0, 120, 212)">` +
          `<span data-testid="add">Add</span></button><button>Not now</button></div>`
      );
      const res = await dispatchCommand(
        { action: "measureElement", testId: "toast", descendants: "buttons" },
        deps
      );
      const items = (res.value as { items: Array<{ text: string; background: string }> }).items;
      expect(items.map((i) => i.text)).toEqual(["Add", "Not now"]);
      expect(items[0].background).toBe("rgb(0, 120, 212)");
      expect(items[1].background).not.toBe("rgb(0, 120, 212)");
    });

    it("fails when the element is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "measureElement", testId: "ghost" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("ghost");
    });
  });

  describe("click", () => {
    it("dispatches a bubbling click the element's handler observes", async () => {
      const { deps, container } = setup(`<button data-testid="go">Go</button>`);
      const handler = vi.fn();
      container.querySelector("button")!.addEventListener("click", handler);

      const res = await dispatchCommand({ action: "click", testId: "go" }, deps);
      expect(res).toEqual({ ok: true, action: "click" });
      expect(handler).toHaveBeenCalledOnce();
    });

    it("fires pointerdown before the click (for Radix-style menu triggers)", async () => {
      const { deps, container } = setup(`<button data-testid="go">Go</button>`);
      const seen: string[] = [];
      const btn = container.querySelector("button")!;
      btn.addEventListener("pointerdown", () => seen.push("pointerdown"));
      btn.addEventListener("mousedown", () => seen.push("mousedown"));
      btn.addEventListener("click", () => seen.push("click"));

      await dispatchCommand({ action: "click", testId: "go" }, deps);
      // A real click opens libraries that open on pointerdown, then fires click.
      expect(seen[0]).toBe("pointerdown");
      expect(seen).toContain("click");
    });

    it("holds the left button on the press and releases it on the release (#4004)", async () => {
      const { deps, container } = setup(`<button data-testid="go">Go</button>`);
      const seen: string[] = [];
      const btn = container.querySelector("button")!;
      btn.addEventListener("mousedown", (e) => seen.push(`mousedown:${e.buttons}`));
      btn.addEventListener("mouseup", (e) => seen.push(`mouseup:${e.buttons}`));

      await dispatchCommand({ action: "click", testId: "go" }, deps);
      // Like a real left click: a handler reading the pressed mask (the
      // remote-desktop canvas) sees the button held, then released.
      expect(seen).toEqual(["mousedown:1", "mouseup:0"]);
    });

    it("fails when the target is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "click", testId: "go" }, deps);
      expect(res.ok).toBe(false);
    });
  });

  describe("doubleClick", () => {
    it("dispatches a dblclick the element's handler observes", async () => {
      const { deps, container } = setup(`<button data-testid="conn">Conn</button>`);
      const handler = vi.fn();
      container.querySelector("button")!.addEventListener("dblclick", handler);

      const res = await dispatchCommand({ action: "doubleClick", testId: "conn" }, deps);
      expect(res).toEqual({ ok: true, action: "doubleClick" });
      expect(handler).toHaveBeenCalledOnce();
    });

    it("fires two click rounds before the dblclick (a real double-click)", async () => {
      const { deps, container } = setup(`<button data-testid="conn">Conn</button>`);
      const seen: string[] = [];
      const btn = container.querySelector("button")!;
      btn.addEventListener("click", () => seen.push("click"));
      btn.addEventListener("dblclick", () => seen.push("dblclick"));

      await dispatchCommand({ action: "doubleClick", testId: "conn" }, deps);
      // Two clicks precede the dblclick, exactly like a real pointer double-click.
      expect(seen).toEqual(["click", "click", "dblclick"]);
    });

    it("fails when the target is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "doubleClick", testId: "conn" }, deps);
      expect(res.ok).toBe(false);
    });
  });

  describe("resizeWindow", () => {
    it("calls the injected resizeWindow dep with the requested size", async () => {
      const resizeWindow = vi.fn(async () => {});
      const { deps } = setup(`<div></div>`, { resizeWindow });

      const res = await dispatchCommand({ action: "resizeWindow", width: 800, height: 600 }, deps);
      expect(res).toEqual({ ok: true, action: "resizeWindow" });
      expect(resizeWindow).toHaveBeenCalledWith(800, 600);
    });

    it("fails with the dep's error when the resize throws", async () => {
      const resizeWindow = vi.fn(async () => {
        throw new Error("window unavailable");
      });
      const { deps } = setup(`<div></div>`, { resizeWindow });

      const res = await dispatchCommand({ action: "resizeWindow", width: 800, height: 600 }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("window unavailable");
    });
  });

  describe("screenshot", () => {
    it("returns the data URL from the injected screenshot dep", async () => {
      const screenshot = vi.fn(async () => "data:image/png;base64,SGVsbG8=");
      const { deps } = setup(`<div></div>`, { screenshot });

      const res = await dispatchCommand({ action: "screenshot" }, deps);
      expect(res).toEqual({
        ok: true,
        action: "screenshot",
        value: "data:image/png;base64,SGVsbG8=",
      });
      expect(screenshot).toHaveBeenCalledOnce();
    });

    it("fails with the dep's error when capture throws", async () => {
      const screenshot = vi.fn(async () => {
        throw new Error("capture unavailable");
      });
      const { deps } = setup(`<div></div>`, { screenshot });

      const res = await dispatchCommand({ action: "screenshot" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("capture unavailable");
    });
  });

  describe("emitEvent", () => {
    it("forwards the event name and payload to the injected emitEvent dep", async () => {
      const emitEvent = vi.fn(async () => {});
      const { deps } = setup(`<div></div>`, { emitEvent });

      const payload = {
        agent_id: "agent-1",
        currentVersion: "0.1.0",
        availableVersion: "0.2.0",
        staged: true,
      };
      const res = await dispatchCommand(
        { action: "emitEvent", event: "agent-update-available", payload },
        deps
      );

      expect(res).toEqual({ ok: true, action: "emitEvent" });
      expect(emitEvent).toHaveBeenCalledWith("agent-update-available", payload);
    });

    it("emits with an undefined payload when none is given", async () => {
      const emitEvent = vi.fn(async () => {});
      const { deps } = setup(`<div></div>`, { emitEvent });

      const res = await dispatchCommand({ action: "emitEvent", event: "some-event" }, deps);

      expect(res.ok).toBe(true);
      expect(emitEvent).toHaveBeenCalledWith("some-event", undefined);
    });

    it("fails when the event name is empty", async () => {
      const emitEvent = vi.fn(async () => {});
      const { deps } = setup(`<div></div>`, { emitEvent });

      const res = await dispatchCommand({ action: "emitEvent", event: "" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("event name");
      expect(emitEvent).not.toHaveBeenCalled();
    });

    it("fails with the dep's error when emitting throws", async () => {
      const emitEvent = vi.fn(async () => {
        throw new Error("event bus unavailable");
      });
      const { deps } = setup(`<div></div>`, { emitEvent });

      const res = await dispatchCommand({ action: "emitEvent", event: "boom" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("event bus unavailable");
    });
  });

  describe("readSerialInputLines", () => {
    const lines = { dsr: true, cts: false, cd: false, ri: false };

    it("forwards the session id to the injected dep and returns the lines", async () => {
      const readSerialInputLines = vi.fn(async () => lines);
      const { deps } = setup(`<div></div>`, { readSerialInputLines });

      const res = await dispatchCommand(
        { action: "readSerialInputLines", sessionId: "session-3" },
        deps
      );

      expect(res).toEqual({ ok: true, action: "readSerialInputLines", value: lines });
      expect(readSerialInputLines).toHaveBeenCalledWith("session-3");
    });

    it("passes through null for a session without serial line control", async () => {
      const readSerialInputLines = vi.fn(async () => null);
      const { deps } = setup(`<div></div>`, { readSerialInputLines });

      const res = await dispatchCommand({ action: "readSerialInputLines", sessionId: "ssh" }, deps);

      expect(res).toEqual({ ok: true, action: "readSerialInputLines", value: null });
    });

    it("fails when the session id is empty", async () => {
      const readSerialInputLines = vi.fn(async () => lines);
      const { deps } = setup(`<div></div>`, { readSerialInputLines });

      const res = await dispatchCommand({ action: "readSerialInputLines", sessionId: "" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("sessionId");
      expect(readSerialInputLines).not.toHaveBeenCalled();
    });

    it("fails cleanly when the dep is not wired", async () => {
      const { deps } = setup(`<div></div>`);

      const res = await dispatchCommand(
        { action: "readSerialInputLines", sessionId: "session-3" },
        deps
      );

      expect(res.ok).toBe(false);
      expect(res.error).toContain("not available");
    });

    it("reports a port error from the dep", async () => {
      const readSerialInputLines = vi.fn(async () => {
        throw new Error("serial line control failed: device gone");
      });
      const { deps } = setup(`<div></div>`, { readSerialInputLines });

      const res = await dispatchCommand(
        { action: "readSerialInputLines", sessionId: "session-3" },
        deps
      );

      expect(res.ok).toBe(false);
      expect(res.error).toContain("device gone");
    });
  });

  describe("severAgentTransport", () => {
    it("forwards the agent id to the injected dep and returns its result", async () => {
      const severAgentTransport = vi.fn(async () => true);
      const { deps } = setup(`<div></div>`, { severAgentTransport });

      const res = await dispatchCommand(
        { action: "severAgentTransport", agentId: "agent-7" },
        deps
      );

      expect(res).toEqual({ ok: true, action: "severAgentTransport", value: true });
      expect(severAgentTransport).toHaveBeenCalledWith("agent-7");
    });

    it("passes through a false result for an unknown/dead agent", async () => {
      const severAgentTransport = vi.fn(async () => false);
      const { deps } = setup(`<div></div>`, { severAgentTransport });

      const res = await dispatchCommand({ action: "severAgentTransport", agentId: "gone" }, deps);

      expect(res).toEqual({ ok: true, action: "severAgentTransport", value: false });
    });

    it("fails when the agent id is empty", async () => {
      const severAgentTransport = vi.fn(async () => true);
      const { deps } = setup(`<div></div>`, { severAgentTransport });

      const res = await dispatchCommand({ action: "severAgentTransport", agentId: "" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("agentId");
      expect(severAgentTransport).not.toHaveBeenCalled();
    });

    it("fails cleanly when the dep is not wired (outside the harness)", async () => {
      const { deps } = setup(`<div></div>`);
      // The base deps in setup() do not include severAgentTransport.

      const res = await dispatchCommand(
        { action: "severAgentTransport", agentId: "agent-7" },
        deps
      );

      expect(res.ok).toBe(false);
      expect(res.error).toContain("not available");
    });

    it("fails with the dep's error when the sever throws", async () => {
      const severAgentTransport = vi.fn(async () => {
        throw new Error("test bridge is not enabled");
      });
      const { deps } = setup(`<div></div>`, { severAgentTransport });

      const res = await dispatchCommand(
        { action: "severAgentTransport", agentId: "agent-7" },
        deps
      );

      expect(res.ok).toBe(false);
      expect(res.error).toContain("test bridge is not enabled");
    });
  });

  describe("closeWindow (#3720)", () => {
    it("requests the close through the injected dep", async () => {
      const closeWindow = vi.fn(async () => {});
      const { deps } = setup(`<div></div>`, { closeWindow });

      const res = await dispatchCommand({ action: "closeWindow" }, deps);

      expect(res).toEqual({ ok: true, action: "closeWindow" });
      expect(closeWindow).toHaveBeenCalledTimes(1);
    });

    it("fails cleanly when the dep is not wired (outside the harness)", async () => {
      const { deps } = setup(`<div></div>`);

      const res = await dispatchCommand({ action: "closeWindow" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("not available");
    });

    it("fails with the dep's error when the close is refused", async () => {
      const closeWindow = vi.fn(async () => {
        throw new Error("test bridge is not enabled");
      });
      const { deps } = setup(`<div></div>`, { closeWindow });

      const res = await dispatchCommand({ action: "closeWindow" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("test bridge is not enabled");
    });
  });

  describe("windowGeometry (#7064)", () => {
    it("returns the injected window geometry", async () => {
      const geometry = {
        label: "win-1",
        scaleFactor: 2,
        outer: { x: 10, y: 20, width: 1600, height: 1256 },
        inner: { x: 10, y: 76, width: 1600, height: 1200 },
        monitors: [],
      };
      const windowGeometry = vi.fn(async () => geometry);
      const { deps } = setup(`<div></div>`, { windowGeometry });

      const res = await dispatchCommand({ action: "windowGeometry" }, deps);

      expect(res).toEqual({ ok: true, action: "windowGeometry", value: geometry });
    });

    it("fails cleanly when the dep is not wired (outside the harness)", async () => {
      const { deps } = setup(`<div></div>`);

      const res = await dispatchCommand({ action: "windowGeometry" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("not available");
    });
  });

  describe("moveWindow (#7064)", () => {
    it("moves the window through the injected dep", async () => {
      const moveWindow = vi.fn(async () => {});
      const { deps } = setup(`<div></div>`, { moveWindow });

      const res = await dispatchCommand({ action: "moveWindow", x: -40, y: 300 }, deps);

      expect(res).toEqual({ ok: true, action: "moveWindow" });
      expect(moveWindow).toHaveBeenCalledWith(-40, 300);
    });

    it("refuses a fractional position without moving", async () => {
      const moveWindow = vi.fn(async () => {});
      const { deps } = setup(`<div></div>`, { moveWindow });

      const res = await dispatchCommand({ action: "moveWindow", x: 1.5, y: 0 }, deps);

      expect(res.ok).toBe(false);
      expect(moveWindow).not.toHaveBeenCalled();
    });

    it("fails cleanly when the dep is not wired (outside the harness)", async () => {
      const { deps } = setup(`<div></div>`);

      const res = await dispatchCommand({ action: "moveWindow", x: 0, y: 0 }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("not available");
    });

    it("fails with the dep's error when the move is refused", async () => {
      const moveWindow = vi.fn(async () => {
        throw new Error("test bridge is not enabled");
      });
      const { deps } = setup(`<div></div>`, { moveWindow });

      const res = await dispatchCommand({ action: "moveWindow", x: 0, y: 0 }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("test bridge is not enabled");
    });
  });

  describe("listWindows (#3720)", () => {
    it("returns the backend window registry", async () => {
      const windows = [{ label: "main", tabCount: 1 }, { label: "win-1" }];
      const listWindows = vi.fn(async () => windows);
      const { deps } = setup(`<div></div>`, { listWindows });

      const res = await dispatchCommand({ action: "listWindows" }, deps);

      expect(res).toEqual({ ok: true, action: "listWindows", value: windows });
    });

    it("fails cleanly when the dep is not wired (outside the harness)", async () => {
      const { deps } = setup(`<div></div>`);

      const res = await dispatchCommand({ action: "listWindows" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("not available");
    });

    it("fails with the dep's error when the registry is unreachable", async () => {
      const listWindows = vi.fn(async () => {
        throw new Error("ipc down");
      });
      const { deps } = setup(`<div></div>`, { listWindows });

      const res = await dispatchCommand({ action: "listWindows" }, deps);

      expect(res.ok).toBe(false);
      expect(res.error).toContain("ipc down");
    });
  });

  describe("drag", () => {
    it("fires mousedown on the handle then mousemove/mouseup with the delta applied", async () => {
      const { deps, container } = setup(`<div data-testid="handle"></div>`);
      const handle = container.querySelector("div") as HTMLElement;
      const events: Array<{ type: string; clientX: number }> = [];
      handle.addEventListener("mousedown", (e) =>
        events.push({ type: "down", clientX: (e as MouseEvent).clientX })
      );
      document.addEventListener("mousemove", (e) =>
        events.push({ type: "move", clientX: (e as MouseEvent).clientX })
      );
      document.addEventListener("mouseup", (e) =>
        events.push({ type: "up", clientX: (e as MouseEvent).clientX })
      );

      const res = await dispatchCommand({ action: "drag", testId: "handle", dx: 100 }, deps);
      expect(res).toEqual({ ok: true, action: "drag" });
      expect(events.map((e) => e.type)).toEqual(["down", "move", "up"]);
      // jsdom rects are zero-sized, so the start is 0 and the move carries dx.
      expect(events[1].clientX - events[0].clientX).toBe(100);
      expect(events[2].clientX - events[0].clientX).toBe(100);
    });

    it("also fires pointer events with the button held during the move (#3693)", async () => {
      const { deps, container } = setup(`<div data-testid="handle"></div>`);
      const handle = container.querySelector("div") as HTMLElement;
      const seq: string[] = [];
      const record = (e: Event) => {
        const buttons = (e as MouseEvent).buttons;
        seq.push(`${e.type}:${(e as MouseEvent).clientY}:${buttons}`);
      };
      handle.addEventListener("pointerdown", record);
      document.addEventListener("pointermove", record);
      document.addEventListener("pointerup", record);

      const res = await dispatchCommand({ action: "drag", testId: "handle", dx: 0, dy: 40 }, deps);
      expect(res).toEqual({ ok: true, action: "drag" });
      expect(seq).toEqual(["pointerdown:0:1", "pointermove:40:1", "pointerup:40:0"]);
    });

    it("fails when the handle is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "drag", testId: "handle", dx: 10 }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("handle");
    });
  });

  describe("dragTo", () => {
    it("fires pointerdown on the source, moves, and releases at the target", async () => {
      const { deps, container } = setup(`<div data-testid="a"></div><div data-testid="b"></div>`);
      const a = container.querySelectorAll("div")[0];
      const seq: string[] = [];
      a.addEventListener("pointerdown", () => seq.push("down"));
      document.addEventListener("pointermove", () => seq.push("move"));
      document.addEventListener("pointerup", () => seq.push("up"));

      const res = await dispatchCommand({ action: "dragTo", fromTestId: "a", toTestId: "b" }, deps);
      expect(res).toEqual({ ok: true, action: "dragTo" });
      expect(seq[0]).toBe("down");
      expect(seq[seq.length - 1]).toBe("up");
      expect(seq.filter((s) => s === "move").length).toBeGreaterThan(0);
    });

    it("presses and moves as a mouse, so no touch long-press menu arms (#4017)", async () => {
      // Radix's ContextMenu trigger arms a 700ms long-press timer for any
      // pointerdown whose pointerType is not "mouse". A drag dispatched with an
      // empty pointerType therefore popped the context menus mid-drag whenever
      // it took longer than 700ms (slow Windows runner).
      const { deps, container } = setup(`<div data-testid="a"></div><div data-testid="b"></div>`);
      const a = container.querySelectorAll("div")[0];
      const types: string[] = [];
      const record = (e: Event) => types.push((e as PointerEvent).pointerType);
      a.addEventListener("pointerdown", record);
      document.addEventListener("pointermove", record);
      document.addEventListener("pointerup", record);

      await dispatchCommand({ action: "dragTo", fromTestId: "a", toTestId: "b" }, deps);
      document.removeEventListener("pointermove", record);
      document.removeEventListener("pointerup", record);
      expect(types.length).toBeGreaterThan(2);
      expect(new Set(types)).toEqual(new Set(["mouse"]));
    });

    it("yields to the event loop between press and release so @dnd-kit can measure", async () => {
      // Regression for #832: @dnd-kit measures droppable rects in a render/effect
      // cycle after activation, so the drag must yield a task between pointerdown
      // and pointerup. A timer scheduled on pointerdown must therefore fire
      // *before* pointerup — proving the gesture is not one synchronous burst.
      const { deps, container } = setup(`<div data-testid="a"></div><div data-testid="b"></div>`);
      const a = container.querySelectorAll("div")[0];
      const seq: string[] = [];
      a.addEventListener("pointerdown", () => {
        seq.push("down");
        setTimeout(() => seq.push("tick"), 0);
      });
      document.addEventListener("pointerup", () => seq.push("up"));

      await dispatchCommand({ action: "dragTo", fromTestId: "a", toTestId: "b" }, deps);
      expect(seq.indexOf("tick")).toBeGreaterThan(-1);
      expect(seq.indexOf("tick")).toBeLessThan(seq.indexOf("up"));
    });

    it("holds the requested modifiers on every pointer event of the gesture", async () => {
      // The file browser reads `altKey` off the drag's pointer events to turn a
      // move into a copy, so the held key must be on press, moves and
      // release alike — as a real held key would be.
      const { deps, container } = setup(`<div data-testid="a"></div><div data-testid="b"></div>`);
      const a = container.querySelectorAll("div")[0];
      const seen: Array<[string, boolean, boolean, boolean, boolean]> = [];
      const record = (e: Event) => {
        const p = e as PointerEvent;
        seen.push([p.type, p.altKey, p.ctrlKey, p.shiftKey, p.metaKey]);
      };
      a.addEventListener("pointerdown", record);
      document.addEventListener("pointermove", record);
      document.addEventListener("pointerup", record);
      try {
        await dispatchCommand(
          { action: "dragTo", fromTestId: "a", toTestId: "b", modifiers: { alt: true } },
          deps
        );
      } finally {
        document.removeEventListener("pointermove", record);
        document.removeEventListener("pointerup", record);
      }
      expect(seen[0][0]).toBe("pointerdown");
      expect(seen[seen.length - 1][0]).toBe("pointerup");
      expect(seen.every(([, alt, ctrl, shift, meta]) => alt && !ctrl && !shift && !meta)).toBe(
        true
      );
    });

    it("holds no modifier by default", async () => {
      const { deps, container } = setup(`<div data-testid="a"></div><div data-testid="b"></div>`);
      const a = container.querySelectorAll("div")[0];
      const alts: boolean[] = [];
      a.addEventListener("pointerdown", (e) => alts.push((e as PointerEvent).altKey));
      await dispatchCommand({ action: "dragTo", fromTestId: "a", toTestId: "b" }, deps);
      expect(alts).toEqual([false]);
    });

    it("snapshots observed elements over the target, before the release", async () => {
      // Mid-drag UI (the drop highlight, the drag chip) is gone after the
      // release, so `observe` must read it while the pointer is still held.
      const { deps, container } = setup(`<div data-testid="a"></div><div data-testid="b"></div>`);
      const b = container.querySelector<HTMLElement>('[data-testid="b"]')!;
      const onMove = () => {
        b.setAttribute("data-drop-highlight", "valid");
        if (!container.querySelector('[data-testid="chip"]')) {
          const chip = document.createElement("div");
          chip.setAttribute("data-testid", "chip");
          chip.textContent = "Move a.txt";
          container.appendChild(chip);
        }
      };
      const onUp = () => {
        b.removeAttribute("data-drop-highlight");
        container.querySelector('[data-testid="chip"]')?.remove();
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      try {
        const res = await dispatchCommand(
          { action: "dragTo", fromTestId: "a", toTestId: "b", observe: ["b", "chip", "gone"] },
          deps
        );
        expect(res).toEqual({
          ok: true,
          action: "dragTo",
          value: {
            b: {
              exists: true,
              text: "",
              attributes: { "data-testid": "b", "data-drop-highlight": "valid" },
            },
            chip: { exists: true, text: "Move a.txt", attributes: { "data-testid": "chip" } },
            gone: { exists: false, text: null, attributes: {} },
          },
        });
      } finally {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
      }
      // The release still happened: the mid-drag UI is gone again.
      expect(b.hasAttribute("data-drop-highlight")).toBe(false);
    });

    it("drags an element onto itself without waiting for it to move away", async () => {
      // A self-drop (a folder onto its own row) is deliberate: source and target
      // are the same element, so their centers always coincide. The overlap wait
      // (#4110) is for two *different* rows stacked mid-layout, not this.
      const { deps, container } = setup(`<div data-testid="a"></div>`);
      const a = container.querySelector<HTMLElement>('[data-testid="a"]')!;
      vi.spyOn(a, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 200, 28));
      const xs: number[] = [];
      const record = (e: Event) => xs.push((e as PointerEvent).clientX);
      a.addEventListener("pointerdown", record);
      document.addEventListener("pointermove", record);
      const frames = vi.spyOn(globalThis, "requestAnimationFrame");
      let frameCalls = 0;
      try {
        const res = await dispatchCommand(
          { action: "dragTo", fromTestId: "a", toTestId: "a" },
          deps
        );
        expect(res).toEqual({ ok: true, action: "dragTo" });
      } finally {
        document.removeEventListener("pointermove", record);
        frameCalls = frames.mock.calls.length;
        frames.mockRestore();
      }
      // Press at the center, wake 12px away (past the activation distance),
      // then come back to release over the element itself.
      expect(xs[0]).toBe(110);
      expect(xs[1]).toBe(122);
      expect(xs[xs.length - 1]).toBe(110);
      // Only the gesture's own frames — no 30-frame overlap wait (2 rAFs each).
      expect(frameCalls).toBeLessThanOrEqual(2 * 7);
    });

    it("fails when an endpoint is absent", async () => {
      const { deps } = setup(`<div data-testid="a"></div>`);
      const res = await dispatchCommand({ action: "dragTo", fromTestId: "a", toTestId: "z" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("z");
    });

    it("resolves a target that mounts only after the drag starts (#2583)", async () => {
      // The PanelDropZone edge/center overlays render *only while a drag is
      // active*, so they are absent at `pointerdown`. dragTo must press first,
      // wake the sensor, then resolve the now-mounted target. Model that: append
      // the drop zone on the source's first pointerdown.
      const { deps, container } = setup(`<div data-testid="tab"></div>`);
      const src = container.querySelector<HTMLElement>('[data-testid="tab"]')!;
      src.addEventListener("pointerdown", () => {
        if (!container.querySelector('[data-testid="zone"]')) {
          const zone = document.createElement("div");
          zone.setAttribute("data-testid", "zone");
          container.appendChild(zone);
        }
      });
      const seq: string[] = [];
      src.addEventListener("pointerdown", () => seq.push("down"));
      document.addEventListener("pointerup", () => seq.push("up"));

      const res = await dispatchCommand(
        { action: "dragTo", fromTestId: "tab", toTestId: "zone" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "dragTo" });
      expect(seq[0]).toBe("down");
      expect(seq[seq.length - 1]).toBe("up");
    });

    it("polls for a drop zone that mounts several frames into the drag (#2668)", async () => {
      // On a loaded/headless runner the drag-start state change takes more than
      // one render/effect cycle to flow through React and mount the PanelDropZone
      // overlays, so the zone is still absent one frame after the wake move. A
      // single wake+resolve raced this and failed as `no element panel-drop-…`
      // across the whole layout-scrollback family on the integration lane. dragTo
      // must keep the drag active and poll across frames until the zone mounts.
      const { deps, container } = setup(`<div data-testid="tab"></div>`);
      let moves = 0;
      document.addEventListener("pointermove", () => {
        moves += 1;
        // Mount the zone only after a few frames of dragging — not on the first
        // wake move — modelling the deferred overlay mount under load.
        if (moves >= 4 && !container.querySelector('[data-testid="zone"]')) {
          const zone = document.createElement("div");
          zone.setAttribute("data-testid", "zone");
          container.appendChild(zone);
        }
      });

      const res = await dispatchCommand(
        { action: "dragTo", fromTestId: "tab", toTestId: "zone" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "dragTo" });
    });

    it("holds the release until a data-drop-over target reports the drag over it (#5268)", async () => {
      // @dnd-kit drops on the `over` it last committed, which lags the last move
      // by two React renders. Releasing right after the last move ended an edge
      // drop on the zone the previous step crossed (the panel's own center), a
      // silent no-op. Model a target that only commits "over" several frames
      // after the final move: the release must wait for it.
      const { deps, container } = setup(
        `<div data-testid="tab"></div><div data-testid="zone" data-drop-over="false"></div>`
      );
      const zone = container.querySelector<HTMLElement>('[data-testid="zone"]')!;
      const seq: string[] = [];
      let moves = 0;
      let commit: ReturnType<typeof setTimeout> | undefined;
      // dnd-kit commits "over" well after the last move (wake + 6 steps) — later
      // than the frame dragTo yields after it (≤100ms).
      const onMove = () => {
        moves += 1;
        if (moves === 7) {
          commit = setTimeout(() => {
            zone.setAttribute("data-drop-over", "true");
            seq.push("over");
          }, 250);
        }
      };
      const onUp = () => seq.push(`up:${zone.getAttribute("data-drop-over")}`);
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      try {
        const res = await dispatchCommand(
          { action: "dragTo", fromTestId: "tab", toTestId: "zone" },
          deps
        );
        expect(res).toEqual({ ok: true, action: "dragTo" });
      } finally {
        clearTimeout(commit);
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
      }
      expect(seq.indexOf("over")).toBeGreaterThan(-1);
      expect(seq[seq.length - 1]).toBe("up:true");
    });

    it("releases anyway when a data-drop-over target never reports over (#5268)", async () => {
      // A bounded wait: a target that never commits must not hang the verb past
      // the bridge's command timeout — release, so no drag is left dangling.
      const { deps } = setup(
        `<div data-testid="tab"></div><div data-testid="zone" data-drop-over="false"></div>`
      );
      let ups = 0;
      const onUp = () => (ups += 1);
      document.addEventListener("pointerup", onUp);
      try {
        const res = await dispatchCommand(
          { action: "dragTo", fromTestId: "tab", toTestId: "zone" },
          deps
        );
        expect(res).toEqual({ ok: true, action: "dragTo" });
      } finally {
        document.removeEventListener("pointerup", onUp);
      }
      expect(ups).toBe(1);
    }, 15000);

    it("releases and fails when a deferred target never mounts (#2583)", async () => {
      // Even when the target is absent both before and after the wake move, the
      // gesture must not leave a drag dangling — it releases, then reports.
      const { deps } = setup(`<div data-testid="tab"></div>`);
      const seq: string[] = [];
      document.addEventListener("pointerup", () => seq.push("up"));

      const res = await dispatchCommand(
        { action: "dragTo", fromTestId: "tab", toTestId: "never" },
        deps
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("never");
      expect(seq).toContain("up");
    });

    it("settles past the drag-end teardown before resolving so a following click is not swallowed (#2609)", async () => {
      // @dnd-kit's PointerSensor.detach() removes its document listeners on a
      // setTimeout(…, 50) — including a capture-phase click listener that
      // stopPropagation's every click. A click verb fired within that window is
      // eaten (the #2609 flake: the tab-group chip a tab was dropped onto never
      // activated on the immediate follow-up click). So dragTo must not resolve
      // until it has waited past that teardown: assert a measurable gap between
      // the final pointerup and dragTo returning.
      const { deps, container } = setup(`<div data-testid="a"></div><div data-testid="b"></div>`);
      const a = container.querySelectorAll("div")[0];
      let upAt = 0;
      a.addEventListener("pointerup", () => {
        upAt = Date.now();
      });
      // (pointerup is dispatched on the document, not the source — listen there.)
      document.addEventListener("pointerup", () => {
        upAt = Date.now();
      });

      await dispatchCommand({ action: "dragTo", fromTestId: "a", toTestId: "b" }, deps);
      const resolvedAt = Date.now();

      expect(upAt).toBeGreaterThan(0);
      // The settle is 80ms; allow scheduling jitter but prove it clears the 50ms
      // dnd-kit teardown window (without the settle this gap is ~0ms).
      expect(resolvedAt - upAt).toBeGreaterThanOrEqual(60);
    });
  });

  describe("type", () => {
    it("sets the value via the native setter and fires an input event", async () => {
      const { deps, container } = setup(`<input data-testid="name" />`);
      const input = container.querySelector("input")!;
      const observed: string[] = [];
      input.addEventListener("input", () => observed.push(input.value));

      const res = await dispatchCommand({ action: "type", testId: "name", text: "hub" }, deps);
      expect(res).toEqual({ ok: true, action: "type" });
      expect(input.value).toBe("hub");
      expect(observed).toEqual(["hub"]);
    });

    it("fails on a non-input element", async () => {
      const { deps } = setup(`<div data-testid="name"></div>`);
      const res = await dispatchCommand({ action: "type", testId: "name", text: "x" }, deps);
      expect(res.ok).toBe(false);
    });

    // A background tab keeps its editor mounted but hidden, with the same testids
    // as the one on screen (#6319): the bridge acts on the one a user sees.
    it.each([
      ["a hidden ancestor", `<div hidden><input data-testid="name" /></div>`],
      [
        "an ancestor not displayed",
        `<div style="display: none"><input data-testid="name" /></div>`,
      ],
    ])("types into the shown field when an earlier duplicate sits in %s", async (_, hidden) => {
      const { deps, container } = setup(`${hidden}<input data-testid="name" id="shown" />`);
      const shown = container.querySelector<HTMLInputElement>("#shown")!;

      const res = await dispatchCommand({ action: "type", testId: "name", text: "hub" }, deps);
      expect(res).toEqual({ ok: true, action: "type" });
      expect(shown.value).toBe("hub");
      expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("");
    });

    it("still finds the only match when it is hidden", async () => {
      const { deps } = setup(`<div hidden><input data-testid="name" /></div>`);
      const res = await dispatchCommand({ action: "exists", testId: "name" }, deps);
      expect(res).toEqual({ ok: true, action: "exists", value: true });
    });
  });

  describe("contextMenu", () => {
    it("dispatches a bubbling contextmenu event the element observes", async () => {
      const { deps, container } = setup(`<button data-testid="conn">A</button>`);
      const handler = vi.fn();
      container.querySelector("button")!.addEventListener("contextmenu", handler);

      const res = await dispatchCommand({ action: "contextMenu", testId: "conn" }, deps);
      expect(res).toEqual({ ok: true, action: "contextMenu" });
      expect(handler).toHaveBeenCalledOnce();
      const event = handler.mock.calls[0][0] as MouseEvent;
      expect(event.bubbles).toBe(true);
      expect(event.button).toBe(2);
    });

    it("fails when the target is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "contextMenu", testId: "conn" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("conn");
    });
  });

  describe("select", () => {
    const OPTIONS = `
      <select data-testid="type">
        <option value="local">Local</option>
        <option value="ssh">SSH</option>
      </select>`;

    it("sets the value via the native setter and fires a change event", async () => {
      const { deps, container } = setup(OPTIONS);
      const select = container.querySelector("select")!;
      const observed: string[] = [];
      select.addEventListener("change", () => observed.push(select.value));

      const res = await dispatchCommand({ action: "select", testId: "type", value: "ssh" }, deps);
      expect(res).toEqual({ ok: true, action: "select" });
      expect(select.value).toBe("ssh");
      expect(observed).toEqual(["ssh"]);
    });

    it("fails on a non-select element", async () => {
      const { deps } = setup(`<input data-testid="type" />`);
      const res = await dispatchCommand({ action: "select", testId: "type", value: "ssh" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/select/i);
    });

    it("fails when the value is not one of the options", async () => {
      const { deps } = setup(OPTIONS);
      const res = await dispatchCommand(
        { action: "select", testId: "type", value: "telnet" },
        deps
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("telnet");
    });

    it("fails when the target is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "select", testId: "type", value: "ssh" }, deps);
      expect(res.ok).toBe(false);
    });
  });

  describe("pressKey", () => {
    it("dispatches keydown + keyup with the given key on the target element", async () => {
      const { deps, container } = setup(`<input data-testid="field" />`);
      const input = container.querySelector("input")!;
      const keys: string[] = [];
      input.addEventListener("keydown", (e) => keys.push(`down:${(e as KeyboardEvent).key}`));
      input.addEventListener("keyup", (e) => keys.push(`up:${(e as KeyboardEvent).key}`));

      const res = await dispatchCommand(
        { action: "pressKey", key: "Enter", testId: "field" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "pressKey" });
      expect(keys).toEqual(["down:Enter", "up:Enter"]);
    });

    it("focuses a focusable target before dispatching so the key lands on it", async () => {
      // A real keystroke always reaches the *focused* element — the browser
      // focuses an element as the default action of a user mousedown, which the
      // synthetic pointer sequence behind `click` does NOT reproduce. Without an
      // explicit focus, Monaco's `textInputFocus` context key stays false and its
      // cursor-navigation / Ctrl+S keybindings no-op even though keydown fires
      // (#2681). Assert the target is the active element at keydown time.
      const { deps, container } = setup(`<textarea data-testid="editor-input"></textarea>`);
      const textarea = container.querySelector("textarea")!;
      expect(document.activeElement).not.toBe(textarea);
      let activeAtKeydown: Element | null = null;
      textarea.addEventListener("keydown", () => {
        activeAtKeydown = document.activeElement;
      });

      const res = await dispatchCommand(
        { action: "pressKey", key: "ArrowDown", testId: "editor-input" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "pressKey" });
      expect(activeAtKeydown).toBe(textarea);
      expect(document.activeElement).toBe(textarea);
    });

    it("fires a focus event on the target before keydown even when focus() no-ops", async () => {
      // On WKWebView, `element.focus()` only takes effect when the webview's
      // document is the key/active window; under CI it silently no-ops, so
      // Monaco's focus tracker never flips `textInputFocus` and its cursor
      // -navigation keybindings (arrows) don't resolve — the flaky macOS half of
      // #2689 (the Save chord still works, as its keybinding only needs
      // `editorId`). The bridge must therefore fire the `focus` event a real
      // focus default action would, so Monaco sees the input focused regardless
      // of whether the OS-level focus stuck. Simulate the no-op focus() here.
      const { deps, container } = setup(`<textarea data-testid="editor-input"></textarea>`);
      const textarea = container.querySelector("textarea")!;
      textarea.focus = () => {}; // reproduce WKWebView's silent no-op focus
      const order: string[] = [];
      textarea.addEventListener("focus", () => order.push("focus"));
      textarea.addEventListener("keydown", () => order.push("keydown"));

      const res = await dispatchCommand(
        { action: "pressKey", key: "ArrowDown", testId: "editor-input" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "pressKey" });
      // A focus event reaches the target before the keydown, so a focus-gated
      // handler (Monaco's `textInputFocus`) is set when the key resolves.
      expect(order).toEqual(["focus", "keydown"]);
    });

    it("dispatches on the focused element when no testId is given", async () => {
      const { deps, container } = setup(`<input data-testid="field" />`);
      const input = container.querySelector("input")!;
      input.focus();
      const keys: string[] = [];
      input.addEventListener("keydown", (e) => keys.push((e as KeyboardEvent).key));

      const res = await dispatchCommand({ action: "pressKey", key: "Escape" }, deps);
      expect(res).toEqual({ ok: true, action: "pressKey" });
      expect(keys).toEqual(["Escape"]);
    });

    it("sends the keyup to where the keydown moved focus, as a real keystroke does", async () => {
      // A real key's keyup reaches the element focused *after* the keydown. The
      // terminal's xterm refocuses itself on any keyup it gets, so a keyup sent
      // back to the terminal after Ctrl+F6 moved focus out pulled focus straight
      // back in: the nightly red of #8780 (test_terminal_leave_keys).
      const { deps, container } = setup(
        `<textarea data-testid="term"></textarea><button data-testid="next">next</button>`
      );
      const term = container.querySelector("textarea")!;
      const next = container.querySelector("button")!;
      term.addEventListener("keydown", () => next.focus());
      term.addEventListener("keyup", () => term.focus());
      const upOn: string[] = [];
      next.addEventListener("keyup", () => upOn.push("next"));
      term.addEventListener("keyup", () => upOn.push("term"));
      term.focus();

      const res = await dispatchCommand({ action: "pressKey", key: "F6", ctrl: true }, deps);

      expect(res).toEqual({ ok: true, action: "pressKey" });
      expect(upOn).toEqual(["next"]);
      expect(document.activeElement).toBe(next);
    });
  });

  describe("editorCursor", () => {
    it("moves the caret through the store's editorActions, not a synthetic key", async () => {
      // The #2694 fix: cursor navigation goes through Monaco's command API via
      // `editorActions.moveCursor` (no focus/keybinding gate), so the verb must
      // forward the direction and repeat count to that action.
      const moveCursor = vi.fn();
      const { deps } = setup(`<div></div>`, {
        getState: () => ({ editorActions: { moveCursor } }),
      });

      const res = await dispatchCommand(
        { action: "editorCursor", direction: "down", times: 2 },
        deps
      );
      expect(res).toEqual({ ok: true, action: "editorCursor" });
      expect(moveCursor).toHaveBeenCalledWith("down", 2);
    });

    it("defaults times to 1", async () => {
      const moveCursor = vi.fn();
      const { deps } = setup(`<div></div>`, {
        getState: () => ({ editorActions: { moveCursor } }),
      });

      await dispatchCommand({ action: "editorCursor", direction: "up" }, deps);
      expect(moveCursor).toHaveBeenCalledWith("up", 1);
    });

    it("fails when no editor is active (editorActions absent)", async () => {
      const { deps } = setup(`<div></div>`, { getState: () => ({ editorActions: null }) });
      const res = await dispatchCommand({ action: "editorCursor", direction: "down" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/no active editor/i);
    });

    it("fails when an explicit testId target is absent", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand(
        { action: "pressKey", key: "Enter", testId: "ghost" },
        deps
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("ghost");
    });

    it("carries modifier flags on the dispatched event (e.g. Ctrl+S)", async () => {
      const { deps, container } = setup(`<input data-testid="field" />`);
      const input = container.querySelector("input")!;
      let seen: KeyboardEvent | undefined;
      input.addEventListener("keydown", (e) => (seen = e as KeyboardEvent));

      const res = await dispatchCommand(
        { action: "pressKey", key: "s", testId: "field", ctrl: true, shift: true },
        deps
      );
      expect(res).toEqual({ ok: true, action: "pressKey" });
      expect(seen?.ctrlKey).toBe(true);
      expect(seen?.shiftKey).toBe(true);
      expect(seen?.metaKey).toBe(false);
      expect(seen?.altKey).toBe(false);
    });

    it("gives the event a real legacy keyCode + code so Monaco can resolve it", async () => {
      const { deps, container } = setup(`<input data-testid="field" />`);
      const input = container.querySelector("input")!;
      let seen: KeyboardEvent | undefined;
      input.addEventListener("keydown", (e) => (seen = e as KeyboardEvent));

      await dispatchCommand({ action: "pressKey", key: "End", testId: "field", ctrl: true }, deps);
      // A synthetic event leaves keyCode 0; the dispatcher restores the legacy
      // numeric (End = 35) that Monaco's StandardKeyboardEvent reads.
      expect(seen?.keyCode).toBe(35);
      expect(seen?.code).toBe("End");
    });

    it("derives keyCode + code for a letter key", async () => {
      const { deps, container } = setup(`<input data-testid="field" />`);
      const input = container.querySelector("input")!;
      let seen: KeyboardEvent | undefined;
      input.addEventListener("keydown", (e) => (seen = e as KeyboardEvent));

      await dispatchCommand({ action: "pressKey", key: "s", testId: "field" }, deps);
      expect(seen?.keyCode).toBe(83);
      expect(seen?.code).toBe("KeyS");
    });
  });

  describe("terminalInput", () => {
    it("sends text plus a trailing newline to the active terminal session", async () => {
      const send = vi.fn(async () => true);
      const { deps } = setup(`<div></div>`, {
        getActiveTabId: () => "tab-1",
        sendTerminalInput: send,
      });
      const res = await dispatchCommand({ action: "terminalInput", text: "ls" }, deps);
      expect(res).toEqual({ ok: true, action: "terminalInput" });
      expect(send).toHaveBeenCalledWith("tab-1", "ls\n");
    });

    it("targets an explicit tabId", async () => {
      const send = vi.fn(async () => true);
      const { deps } = setup(`<div></div>`, { sendTerminalInput: send });
      const res = await dispatchCommand(
        { action: "terminalInput", text: "whoami", tabId: "tab-9" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "terminalInput" });
      expect(send).toHaveBeenCalledWith("tab-9", "whoami\n");
    });

    it("fails when there is no active terminal", async () => {
      const send = vi.fn(async () => true);
      const { deps } = setup(`<div></div>`, { sendTerminalInput: send });
      const res = await dispatchCommand({ action: "terminalInput", text: "ls" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/no .*terminal/i);
      expect(send).not.toHaveBeenCalled();
    });

    it("fails when no session is registered for the tab", async () => {
      const { deps } = setup(`<div></div>`, {
        getActiveTabId: () => "tab-1",
        sendTerminalInput: async () => false,
      });
      const res = await dispatchCommand({ action: "terminalInput", text: "ls" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("tab-1");
    });
  });

  describe("readTerminal", () => {
    it("reads the active terminal when no tabId is given", async () => {
      const { deps } = setup(`<div></div>`, {
        getActiveTabId: () => "tab-1",
        readTerminal: (tabId) => (tabId === "tab-1" ? "user@host:~$ ls\n" : undefined),
      });
      const res = await dispatchCommand({ action: "readTerminal" }, deps);
      expect(res).toEqual({ ok: true, action: "readTerminal", value: "user@host:~$ ls\n" });
    });

    it("reads an explicit tabId", async () => {
      const read = vi.fn((tabId: string, join: boolean) =>
        tabId === "tab-9" && join ? "joined\n" : undefined
      );
      const { deps } = setup(`<div></div>`, { readTerminal: read });
      const res = await dispatchCommand(
        { action: "readTerminal", tabId: "tab-9", joinFullWidthRows: true },
        deps
      );
      expect(res.value).toBe("joined\n");
      expect(read).toHaveBeenCalledWith("tab-9", true);
    });

    it("fails when there is no active terminal", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "readTerminal" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/no .*terminal/i);
    });

    it("fails when the requested terminal is not registered", async () => {
      const { deps } = setup(`<div></div>`, { readTerminal: () => undefined });
      const res = await dispatchCommand({ action: "readTerminal", tabId: "ghost" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("ghost");
    });
  });

  describe("scrollTerminal", () => {
    it("scrolls the active terminal by a signed line delta", async () => {
      const scroll = vi.fn(() => true);
      const { deps } = setup(`<div></div>`, {
        getActiveTabId: () => "tab-1",
        scrollTerminal: scroll,
      });
      const res = await dispatchCommand({ action: "scrollTerminal", lines: -2000 }, deps);
      expect(res).toEqual({ ok: true, action: "scrollTerminal" });
      expect(scroll).toHaveBeenCalledWith("tab-1", -2000, false);
    });

    it("jumps to the bottom and defaults a missing line delta to 0", async () => {
      const scroll = vi.fn(() => true);
      const { deps } = setup(`<div></div>`, { scrollTerminal: scroll });
      const res = await dispatchCommand(
        { action: "scrollTerminal", toBottom: true, tabId: "tab-9" },
        deps
      );
      expect(res).toEqual({ ok: true, action: "scrollTerminal" });
      expect(scroll).toHaveBeenCalledWith("tab-9", 0, true);
    });

    it("fails when there is no active terminal", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "scrollTerminal", lines: 1 }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/no .*terminal/i);
    });

    it("fails when the requested terminal is not registered", async () => {
      const { deps } = setup(`<div></div>`, { scrollTerminal: () => false });
      const res = await dispatchCommand({ action: "scrollTerminal", tabId: "ghost" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("ghost");
    });
  });

  describe("getTerminalViewport", () => {
    it("reads the active terminal's viewport position", async () => {
      const { deps } = setup(`<div></div>`, {
        getActiveTabId: () => "tab-1",
        getTerminalViewport: (tabId) =>
          tabId === "tab-1" ? { viewportY: 5, baseY: 42 } : undefined,
      });
      const res = await dispatchCommand({ action: "getTerminalViewport" }, deps);
      expect(res).toEqual({
        ok: true,
        action: "getTerminalViewport",
        value: { viewportY: 5, baseY: 42 },
      });
    });

    it("reads an explicit tabId", async () => {
      const { deps } = setup(`<div></div>`, {
        getTerminalViewport: (tabId) =>
          tabId === "tab-9" ? { viewportY: 0, baseY: 0 } : undefined,
      });
      const res = await dispatchCommand({ action: "getTerminalViewport", tabId: "tab-9" }, deps);
      expect(res.value).toEqual({ viewportY: 0, baseY: 0 });
    });

    it("fails when there is no active terminal", async () => {
      const { deps } = setup(`<div></div>`);
      const res = await dispatchCommand({ action: "getTerminalViewport" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/no .*terminal/i);
    });

    it("fails when the requested terminal is not registered", async () => {
      const { deps } = setup(`<div></div>`, { getTerminalViewport: () => undefined });
      const res = await dispatchCommand({ action: "getTerminalViewport", tabId: "ghost" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("ghost");
    });
  });

  describe("getState", () => {
    it("returns the whole snapshot when no path is given", async () => {
      const { deps } = setup(`<div></div>`, {
        getState: () => ({ activePanelId: "p1", sidebarCollapsed: false }),
      });
      const res = await dispatchCommand({ action: "getState" }, deps);
      expect(res.value).toEqual({ activePanelId: "p1", sidebarCollapsed: false });
    });

    it("treats an explicit null path like an omitted one (JSON clients send null)", async () => {
      const { deps } = setup(`<div></div>`, {
        getState: () => ({ activePanelId: "p1" }),
      });
      // A remote JSON client (e.g. the Python harness) serializes an absent
      // optional as `null`, not `undefined`.
      const res = await dispatchCommand({ action: "getState", path: null } as never, deps);
      expect(res.ok).toBe(true);
      expect(res.value).toEqual({ activePanelId: "p1" });
    });

    it("resolves a dot-path into nested state", async () => {
      const { deps } = setup(`<div></div>`, {
        getState: () => ({ rootPanel: { activeTabId: "tab-7" } }),
      });
      const res = await dispatchCommand(
        { action: "getState", path: "rootPanel.activeTabId" },
        deps
      );
      expect(res.value).toBe("tab-7");
    });

    it("fails on an unresolvable path", async () => {
      const { deps } = setup(`<div></div>`, { getState: () => ({ a: {} }) });
      const res = await dispatchCommand({ action: "getState", path: "a.b.c" }, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("a.b.c");
    });
  });

  describe("unknown command", () => {
    it("fails gracefully", async () => {
      const { deps } = setup(`<div></div>`);
      // deliberately bypass the type system to simulate a malformed command
      const res = await dispatchCommand({ action: "frobnicate" } as never, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("frobnicate");
    });
  });
});
