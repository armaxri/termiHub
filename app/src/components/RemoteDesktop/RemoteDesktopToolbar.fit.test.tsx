/**
 * The remote-desktop toolbar squeezes itself to fit a narrow tab (#6938):
 * shorter labels first, then the secondary actions move into "More actions",
 * and every control keeps its accessible name.
 *
 * jsdom has no layout, so the tests fake it: the toolbar's content overflows
 * until its squeeze level (`data-fit`) reaches `fitsAt`, and a controllable
 * ResizeObserver reports the surface width.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { tooltipOf } from "@/test/tooltip";
import { RemoteDesktopToolbar } from "./RemoteDesktopToolbar";
import { MAX_FIT_LEVEL, toolbarFitAt } from "./toolbarFit";
import type { CommandKeyMode } from "./keyboardInput";
import type { MonitorRect } from "@/types/remoteDesktop";

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;
/** The squeeze level at which the faked toolbar content fits. */
let fitsAt = 0;

const TWO_MONITORS: MonitorRect[] = [
  { x: 0, y: 0, width: 1280, height: 720, primary: true, scale: 1 },
  { x: 1280, y: 0, width: 1280, height: 720, primary: false, scale: 1 },
];

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const fit = () => Number(q("remote-desktop-toolbar")?.getAttribute("data-fit"));

function handlers() {
  return {
    onSendCtrlAltDel: vi.fn(),
    onSendWindowsKey: vi.fn(),
    onToggleClipboard: vi.fn(),
    onScaleModeChange: vi.fn(),
    onToggleFullscreen: vi.fn(),
    onDisconnect: vi.fn(),
    onCycleViewport: vi.fn(),
    onToggleFiles: vi.fn(),
  };
}

function render(
  over: { captured?: boolean; commandKey?: CommandKeyMode | null; host?: string } = {},
  h = handlers()
) {
  act(() =>
    root.render(
      <div className="rd-surface">
        <RemoteDesktopToolbar
          host={over.host ?? "desk.example"}
          protocol="rdp"
          resolution={{ width: 2560, height: 720 }}
          viewOnly={false}
          scaleMode="fit"
          captured={over.captured ?? true}
          commandKey={over.commandKey === undefined ? "ctrl" : over.commandKey}
          monitors={TWO_MONITORS}
          viewport={0}
          filesButton="active"
          {...h}
        />
      </div>
    )
  );
  return h;
}

function openMore() {
  const trigger = q("remote-desktop-more");
  if (!trigger) throw new Error("no More actions trigger");
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

const menuItem = (id: string) =>
  document.querySelector<HTMLElement>(`[role="menuitem"][data-testid="${id}"]`);

describe("toolbarFitAt (#6938)", () => {
  it("only ever adds squeeze steps as the level rises", () => {
    let previous = toolbarFitAt(0);
    expect(Object.values(previous).every((on) => !on)).toBe(true);
    for (let level = 1; level <= MAX_FIT_LEVEL; level++) {
      const next = toolbarFitAt(level);
      for (const [step, on] of Object.entries(previous)) {
        if (on) expect(next[step as keyof typeof next], `${step} at ${level}`).toBe(true);
      }
      previous = next;
    }
    expect(Object.values(previous).every(Boolean)).toBe(true);
  });
});

describe("RemoteDesktopToolbar — fitting a narrow tab (#6938)", () => {
  let scrollWidth: PropertyDescriptor | undefined;
  let clientWidth: PropertyDescriptor | undefined;

  beforeEach(() => {
    fitsAt = 0;
    ro = installResizeObserverMock();
    scrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
    clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 100,
    });
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.testid !== "remote-desktop-toolbar") return 0;
        return Number(this.dataset.fit ?? 0) < fitsAt ? 200 : 100;
      },
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    ro.restore();
    if (scrollWidth) Object.defineProperty(HTMLElement.prototype, "scrollWidth", scrollWidth);
    if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
  });

  it("keeps every control inline and labelled when it fits", () => {
    render();
    expect(fit()).toBe(0);
    expect(q("remote-desktop-more")).toBeNull();
    expect(container.querySelector(".rd-toolbar__res")?.textContent).toBe("2560×720");
    expect(q("remote-desktop-scale")?.textContent).toBe("Fit to tab");
    expect(q("remote-desktop-release-hint")?.textContent).toContain("Keyboard goes to the remote");
  });

  it("drops the resolution, then shortens the hint and the scale button", () => {
    fitsAt = 2;
    render({ captured: false });
    expect(fit()).toBe(2);
    expect(container.querySelector(".rd-toolbar__res")).toBeNull();
    const scale = q("remote-desktop-scale");
    expect(scale?.textContent).toBe("");
    expect(scale?.getAttribute("aria-label")).toBe("Scaling: Fit to tab");
    const hint = q("remote-desktop-release-hint");
    expect(hint?.querySelector("[aria-hidden]:not(svg)")?.textContent).toBe("To termiHub");
    // The full sentence stays the accessible text.
    expect(hint?.querySelector(".sr-only")?.textContent).toBe(
      "Keyboard to termiHub · click the desktop to type"
    );
  });

  it("keeps the captured hint's chord and a short ⌘ note readable", () => {
    fitsAt = 2;
    render({ captured: true, commandKey: "meta" });
    const hint = q("remote-desktop-release-hint");
    expect(hint?.querySelector("kbd")?.textContent).toBe("Ctrl+Shift+Alt");
    expect(q("remote-desktop-command-hint")?.textContent).toBe("⌘ = Win");
    expect(tooltipOf(hint)).toMatch(/⌘ is sent as the Windows key/);
  });

  it("words the short captured hint like the full one (#9888)", () => {
    fitsAt = 2;
    render({ captured: true, commandKey: null });
    const hint = q("remote-desktop-release-hint");
    expect(hint?.querySelector("[aria-hidden]:not(svg)")?.textContent).toBe(
      "To remote · Ctrl+Shift+Alt releases"
    );
    expect(hint?.querySelector(".sr-only")?.textContent).toBe(
      "Keyboard goes to the remote · press Ctrl+Shift+Alt to release"
    );
  });

  it("moves the secondary actions into More actions, which runs them", () => {
    fitsAt = 3;
    const h = render();
    expect(fit()).toBe(3);
    for (const id of [
      "remote-desktop-cad",
      "remote-desktop-windows-key",
      "remote-desktop-scale",
      "remote-desktop-fullscreen",
    ]) {
      expect(q(id), id).toBeNull();
    }
    // Clipboard, Files, the monitor selector and Disconnect stay in the bar.
    for (const id of [
      "remote-desktop-clipboard-btn",
      "remote-desktop-files-btn",
      "remote-desktop-monitor",
      "remote-desktop-disconnect",
    ]) {
      expect(q(id), id).not.toBeNull();
    }
    expect(q("remote-desktop-more")?.getAttribute("aria-label")).toBe("More actions");

    openMore();
    expect(menuItem("remote-desktop-cad")?.textContent).toBe("Send Ctrl+Alt+Del");
    expect(menuItem("remote-desktop-windows-key")?.textContent).toBe("Send Windows key");
    // Scaling is a sub-menu naming the current mode (#8477).
    const scaling = menuItem("remote-desktop-scale");
    expect(scaling?.textContent).toBe("ScalingFit to tab");
    expect(scaling?.getAttribute("aria-label")).toBe("Scaling: Fit to tab");
    expect(scaling?.getAttribute("aria-haspopup")).toBe("menu");
    expect(menuItem("remote-desktop-fullscreen")?.textContent).toBe("Full screen");
    // The open menu keeps the hover toolbar shown.
    expect(q("remote-desktop-toolbar")?.classList.contains("rd-toolbar--revealed")).toBe(true);
    act(() => menuItem("remote-desktop-cad")?.click());
    expect(h.onSendCtrlAltDel).toHaveBeenCalledTimes(1);
  });

  it("shows only the host icon next, keeping the name accessible", () => {
    fitsAt = 4;
    render({ host: "build-server.example" });
    const badge = container.querySelector(".rd-toolbar__host");
    expect(tooltipOf(badge)).toBe("build-server.example");
    expect(badge?.querySelector(".sr-only")?.textContent).toBe("build-server.example");
  });

  it("moves the monitor selector, then drops the ⌘ note from the bar last", () => {
    fitsAt = 5;
    render();
    expect(q("remote-desktop-monitor")).toBeNull();
    expect(q("remote-desktop-command-hint")?.textContent).toBe("⌘ = Ctrl");
    openMore();
    expect(menuItem("remote-desktop-monitor")?.textContent).toMatch(/^Showing: Monitor 1/);

    fitsAt = MAX_FIT_LEVEL;
    render({ commandKey: "meta" });
    expect(fit()).toBe(MAX_FIT_LEVEL);
    expect(q("remote-desktop-command-hint")).toBeNull();
    const hint = q("remote-desktop-release-hint");
    expect(hint?.textContent).toContain("⌘ = Windows key");
    expect(hint?.querySelector("kbd")?.textContent).toBe("Ctrl+Shift+Alt");
  });

  it("gets its labels back when the tab grows", () => {
    fitsAt = 3;
    render();
    expect(fit()).toBe(3);
    fitsAt = 0;
    act(() => ro.resize(1200));
    expect(fit()).toBe(0);
    expect(q("remote-desktop-cad")).not.toBeNull();
    expect(q("remote-desktop-more")).toBeNull();
  });
});
