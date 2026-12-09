/**
 * Showing a view by command moves keyboard focus into it (#7171): the
 * palette's "Show …" entries, the Services shortcut and Toggle sidebar. Hiding
 * the sidebar with Toggle sidebar hands focus back to the terminal area.
 *
 * The shell here is a stand-in for the real one: an `aside.sidebar` that
 * renders the store's view (like `Sidebar`) and a `main.terminal-view` holding
 * a textarea that plays the focused terminal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { buildAppCommands } from "@/services/appCommands";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { buildCommands } from "@/services/commands";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { focusSidebarWhenShown } from "./sidebarFocus";

setupSettingsRegion();

/** A minimal app shell: the sidebar mirrors the store, the terminal stays put. */
function Shell() {
  useKeyboardShortcuts();
  const view = useAppStore((s) => s.sidebarView);
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  return createElement(
    "div",
    null,
    collapsed
      ? null
      : createElement(
          "aside",
          { className: "sidebar", "data-view": view },
          createElement("input", { "aria-label": `${view} filter`, "data-testid": "filter" })
        ),
    createElement(
      "main",
      { className: "terminal-view" },
      createElement("textarea", { "data-testid": "terminal" })
    )
  );
}

let container: HTMLDivElement;
let root: Root;

const terminal = () => document.querySelector<HTMLTextAreaElement>("[data-testid='terminal']")!;
const focusIsInSidebar = () =>
  document.querySelector("aside.sidebar")?.contains(document.activeElement) ?? false;

/** Let the post-render focus step (one animation frame or a few) run. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    sidebarView: "connections",
    sidebarCollapsed: true,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(createElement(Shell)));
  terminal().focus();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearOverrides();
  vi.useRealTimers();
});

function runAppCommand(id: string): void {
  const command = buildAppCommands().find((c) => c.id === id);
  if (!command) throw new Error(`no app command ${id}`);
  act(() => command.run());
}

describe("Show <view> from the palette (#7171)", () => {
  it("opens the file browser and moves focus into it", async () => {
    runAppCommand("show-view-files");
    await settle();
    expect(useAppStore.getState().sidebarView).toBe("files");
    expect(focusIsInSidebar()).toBe(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("files filter");
  });

  it("keeps an already shown view open and focuses it", async () => {
    act(() => useAppStore.setState({ sidebarView: "files", sidebarCollapsed: false }));
    terminal().focus();
    runAppCommand("show-view-files");
    await settle();
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    expect(focusIsInSidebar()).toBe(true);
  });

  it("waits for an open dialog to close before taking focus", async () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    runAppCommand("show-view-files");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(document.activeElement).toBe(terminal());
    dialog.remove();
    await settle();
    expect(focusIsInSidebar()).toBe(true);
  });
});

describe("the Services shortcut (#7171)", () => {
  it("shows Services and focuses it, from the command", async () => {
    act(() => CONTEXT_COMMANDS["show-services"].run());
    await settle();
    expect(useAppStore.getState().sidebarView).toBe("services");
    expect(focusIsInSidebar()).toBe(true);
  });

  it("shows Services and focuses it, from the key", async () => {
    setOverride("show-services", { key: "F9", ctrl: true, alt: true });
    act(() => {
      terminal().dispatchEvent(
        new KeyboardEvent("keydown", { key: "F9", ctrlKey: true, altKey: true, bubbles: true })
      );
    });
    await settle();
    expect(useAppStore.getState().sidebarView).toBe("services");
    expect(focusIsInSidebar()).toBe(true);
  });
});

describe("Toggle sidebar (#7171)", () => {
  function pressToggle(): void {
    act(() => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "F9", ctrlKey: true, shiftKey: true, bubbles: true })
      );
    });
  }

  beforeEach(() => setOverride("toggle-sidebar", { key: "F9", ctrl: true, shift: true }));

  it("focuses the sidebar when it opens and the terminal when it closes", async () => {
    pressToggle();
    await settle();
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    expect(focusIsInSidebar()).toBe(true);

    pressToggle();
    await settle();
    expect(useAppStore.getState().sidebarCollapsed).toBe(true);
    expect(document.activeElement).toBe(terminal());
  });

  it("does the same from the palette", async () => {
    const toggle = buildCommands().find((c) => c.id === "toggle-sidebar")!;
    act(() => toggle.run());
    await settle();
    expect(focusIsInSidebar()).toBe(true);

    act(() => toggle.run());
    await settle();
    expect(document.activeElement).toBe(terminal());
  });
});

describe("focusSidebarWhenShown", () => {
  it("gives up when another view shows in the meantime", async () => {
    act(() => useAppStore.setState({ sidebarView: "files", sidebarCollapsed: false }));
    terminal().focus();
    focusSidebarWhenShown("services");
    await settle();
    expect(document.activeElement).toBe(terminal());
  });

  it("leaves focus alone for a view shown without a command", async () => {
    const spy = vi.spyOn(terminal(), "blur");
    act(() => useAppStore.getState().setSidebarView("files"));
    await settle();
    expect(document.activeElement).toBe(terminal());
    expect(spy).not.toHaveBeenCalled();
  });
});
