/**
 * The "Latest output" pill (#6752): appears only while scrolled up with new
 * output below, says how many lines, scrolls to the bottom on click or on the
 * "Scroll to latest output" command, never takes focus from the terminal, and
 * follows the fresh xterm a reconnect registers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { checkA11y } from "@/test/axe";

const announce = vi.fn();
vi.mock("@/services/announcer", () => ({
  announce: (...args: unknown[]) => announce(...args),
}));

const settings = { screenReaderMode: false };
vi.mock("@/services/workspaceSettings", () => ({
  useEffectiveSettings: () => settings,
}));

/** A stand-in xterm whose buffer position the test drives. */
class FakeXterm {
  viewportY = 0;
  baseY = 100;
  lineFeed = new Set<() => void>();
  scroll = new Set<() => void>();
  scrollToBottom = vi.fn(() => {
    this.viewportY = this.baseY;
    this.scroll.forEach((l) => l());
  });
  constructor() {
    this.viewportY = this.baseY;
  }
  get buffer() {
    return { active: { viewportY: this.viewportY, baseY: this.baseY } };
  }
  onLineFeed(l: () => void) {
    this.lineFeed.add(l);
    return { dispose: () => this.lineFeed.delete(l) };
  }
  onScroll(l: () => void) {
    this.scroll.add(l);
    return { dispose: () => this.scroll.delete(l) };
  }
  scrollUp(y: number) {
    this.viewportY = y;
    this.scroll.forEach((l) => l());
  }
  write(n: number) {
    for (let i = 0; i < n; i++) {
      const atBottom = this.viewportY >= this.baseY;
      this.baseY += 1;
      if (atBottom) this.viewportY = this.baseY;
      this.lineFeed.forEach((l) => l());
    }
  }
}

let xterm = new FakeXterm();
const registerListeners = new Set<() => void>();
const focusTerminal = vi.fn();

// Stable like the real registry's callbacks, so effects do not re-run.
const registry = {
  getTerminalHandles: () => ({ xterm }),
  onRegister: (_tabId: string, listener: () => void) => {
    registerListeners.add(listener);
    return () => {
      registerListeners.delete(listener);
    };
  },
  focusTerminal,
};
vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => registry,
}));

import { LatestOutputPill, SCROLL_TO_LATEST_EVENT } from "./LatestOutputPill";

const PILL = '[data-testid="terminal-latest-output-t1"]';

describe("LatestOutputPill (#6752)", () => {
  let container: HTMLDivElement;
  let root: Root;

  /** Run pending animation frames (the tracker publishes on the next frame). */
  async function nextFrame(): Promise<void> {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }

  const pill = () => container.querySelector<HTMLButtonElement>(PILL);

  beforeEach(() => {
    xterm = new FakeXterm();
    settings.screenReaderMode = false;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<LatestOutputPill tabId="t1" />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    registerListeners.clear();
    vi.clearAllMocks();
  });

  it("is hidden at the bottom, even while output arrives", async () => {
    xterm.write(20);
    await nextFrame();
    expect(pill()).toBeNull();
  });

  it("is hidden while scrolled up until output arrives below", async () => {
    xterm.scrollUp(40);
    await nextFrame();
    expect(pill()).toBeNull();

    xterm.write(240);
    await nextFrame();
    expect(pill()).not.toBeNull();
    expect(pill()!.textContent).toContain("Latest output");
    expect(pill()!.textContent).toContain("240 new lines");
    expect(pill()!.getAttribute("aria-label")).toMatch(
      /^Scroll to latest output, 240 new lines below/
    );
    // No native title repeating the visible label (#9861).
    expect(pill()!.hasAttribute("title")).toBe(false);
    expect(xterm.viewportY).toBe(40);
    expect(xterm.scrollToBottom).not.toHaveBeenCalled();
  });

  it("says 1 new line in the singular", async () => {
    xterm.scrollUp(40);
    xterm.write(1);
    await nextFrame();
    expect(pill()!.textContent).toContain("1 new line");
    expect(pill()!.textContent).not.toContain("1 new lines");
  });

  it("has no accessibility violations", async () => {
    xterm.scrollUp(40);
    xterm.write(3);
    await nextFrame();
    await checkA11y(container);
  });

  it("scrolls to the bottom and hides on click, without taking focus", async () => {
    xterm.scrollUp(40);
    xterm.write(5);
    await nextFrame();

    const terminalInput = document.createElement("textarea");
    document.body.appendChild(terminalInput);
    terminalInput.focus();

    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => {
      pill()!.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    act(() => pill()!.click());

    expect(xterm.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(pill()).toBeNull();
    expect(document.activeElement).toBe(terminalInput);
    expect(focusTerminal).not.toHaveBeenCalled();
    terminalInput.remove();
  });

  it("hands focus back to the terminal when activated from the keyboard", async () => {
    xterm.scrollUp(40);
    xterm.write(5);
    await nextFrame();
    pill()!.focus();
    act(() => pill()!.click());
    expect(focusTerminal).toHaveBeenCalledWith("t1");
  });

  it("hides when the user scrolls back to the bottom", async () => {
    xterm.scrollUp(40);
    xterm.write(5);
    await nextFrame();
    xterm.scrollUp(xterm.baseY);
    await nextFrame();
    expect(pill()).toBeNull();
  });

  it("scrolls on the Scroll to latest output command for its own tab only", async () => {
    xterm.scrollUp(40);
    xterm.write(5);
    await nextFrame();

    act(() => {
      window.dispatchEvent(new CustomEvent(SCROLL_TO_LATEST_EVENT, { detail: { tabId: "t2" } }));
    });
    expect(xterm.scrollToBottom).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new CustomEvent(SCROLL_TO_LATEST_EVENT, { detail: { tabId: "t1" } }));
    });
    expect(xterm.scrollToBottom).toHaveBeenCalledTimes(1);
    expect(pill()).toBeNull();
  });

  it("announces new output once per scrolled-up period in screen reader mode", async () => {
    settings.screenReaderMode = true;
    act(() => root.render(<LatestOutputPill tabId="t1" />));
    xterm.scrollUp(40);
    xterm.write(2);
    await nextFrame();
    xterm.write(2);
    await nextFrame();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("New output below");

    xterm.scrollUp(xterm.baseY);
    await nextFrame();
    xterm.scrollUp(10);
    xterm.write(1);
    await nextFrame();
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it("does not announce outside screen reader mode", async () => {
    xterm.scrollUp(40);
    xterm.write(2);
    await nextFrame();
    expect(announce).not.toHaveBeenCalled();
  });

  it("follows the fresh xterm a reconnect registers", async () => {
    const old = xterm;
    xterm = new FakeXterm();
    act(() => registerListeners.forEach((l) => l()));
    expect(old.lineFeed.size).toBe(0);

    xterm.scrollUp(40);
    xterm.write(4);
    await nextFrame();
    expect(pill()!.textContent).toContain("4 new lines");
  });
});
