/**
 * The panel with the active frame is the panel that holds focus (#8592).
 *
 * After Split right / Split down — by the shortcut or from the palette — the
 * new, empty panel is the active one, so focus moves to its first next step and
 * the split is announced. Focus panel left/right moves focus into an empty
 * neighbour too, not only into a neighbour that shows a terminal.
 *
 * The shell is a stand-in for `SplitView`: a `main.terminal-view` with one
 * `panel-content-<id>` per leaf, a textarea per terminal tab (it takes focus on
 * `termihub:focus-terminal`, like the terminal registry) and an empty panel's
 * "New terminal" button in `.split-view__empty-panel`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getActivePanelId, useLayoutRenderTree } from "@/store/layoutSelectors";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { buildCommands } from "@/services/commands";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { onAnnouncement, resetAnnouncerForTest } from "@/services/announcer";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { getAllLeaves } from "@/utils/panelTree";

setupSettingsRegion();

/** Every leaf panel, its terminals and, when empty, its "New terminal" step. */
function Shell() {
  useKeyboardShortcuts();
  const rootPanel = useLayoutRenderTree();
  useEffect(() => {
    const onFocusTerminal = (e: Event) => {
      const { tabId } = (e as CustomEvent<{ tabId: string }>).detail;
      document.querySelector<HTMLElement>(`[data-terminal='${tabId}']`)?.focus();
    };
    window.addEventListener("termihub:focus-terminal", onFocusTerminal);
    return () => window.removeEventListener("termihub:focus-terminal", onFocusTerminal);
  }, []);
  return (
    <main className="terminal-view">
      {getAllLeaves(rootPanel).map((leaf) => (
        <div key={leaf.id} data-testid={`panel-content-${leaf.id}`}>
          {leaf.tabs.length === 0 ? (
            <div className="split-view__empty-panel">
              <button type="button" data-testid={`new-terminal-${leaf.id}`}>
                New terminal
              </button>
            </div>
          ) : (
            leaf.tabs.map((tab) => (
              <textarea key={tab.id} aria-label={tab.title} data-terminal={tab.id} />
            ))
          )}
        </div>
      ))}
    </main>
  );
}

let container: HTMLDivElement;
let root: Root;
let spoken: string[];

/** The panel element of `panelId`. */
const panel = (panelId: string) =>
  document.querySelector(`[data-testid='panel-content-${panelId}']`);
/** Whether focus is inside panel `panelId`. */
const focusIsIn = (panelId: string) => panel(panelId)?.contains(document.activeElement) ?? false;

/** Let the post-render focus step and the announcer's coalescing run. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100);
  });
}

/** Press `key` with Ctrl+Alt on the focused element. */
function press(key: string): void {
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, ctrlKey: true, altKey: true, bubbles: true })
    );
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  resetAnnouncerForTest();
  spoken = [];
  onAnnouncement((a) => spoken.push(a.message));
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.getState().addTab("Bash 1", "local", { type: "local", config: {} });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Shell />));
  document.querySelector<HTMLElement>("[data-terminal]")!.focus();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearOverrides();
  resetAnnouncerForTest();
  vi.useRealTimers();
});

describe("a split moves focus into the new panel (#8592)", () => {
  it("Split right by the shortcut focuses the new panel's New terminal and says so", async () => {
    setOverride("split-right", { key: "F9", ctrl: true, alt: true });
    const before = getActivePanelId();
    press("F9");
    await settle();
    const after = getActivePanelId()!;
    expect(after).not.toBe(before);
    expect(focusIsIn(after)).toBe(true);
    expect(document.activeElement?.getAttribute("data-testid")).toBe(`new-terminal-${after}`);
    expect(spoken).toEqual(["Split right. The new panel is empty."]);
  });

  it("Split down by the shortcut focuses the new panel and says so", async () => {
    setOverride("split-down", { key: "F10", ctrl: true, alt: true });
    press("F10");
    await settle();
    expect(focusIsIn(getActivePanelId()!)).toBe(true);
    expect(spoken).toEqual(["Split down. The new panel is empty."]);
  });

  it("Split right from the palette focuses the new panel", async () => {
    const command = buildCommands().find((c) => c.id === "split-right");
    act(() => command!.run());
    await settle();
    expect(focusIsIn(getActivePanelId()!)).toBe(true);
    expect(spoken).toEqual(["Split right. The new panel is empty."]);
  });
});

describe("Focus panel moves focus into an empty neighbour (#8592)", () => {
  it("Focus panel right lands on the empty panel's New terminal", async () => {
    const left = getActivePanelId()!;
    act(() => useAppStore.getState().splitPanel("horizontal"));
    const right = getActivePanelId()!;
    act(() => useAppStore.getState().setActivePanel(left));
    document.querySelector<HTMLElement>("[data-terminal]")!.focus();
    act(() => CONTEXT_COMMANDS["focus-right"].run());
    await settle();
    expect(getActivePanelId()).toBe(right);
    expect(focusIsIn(right)).toBe(true);
  });
});
