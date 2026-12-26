/**
 * Tests for the broadcast status-bar pill (#1957).
 *
 * While broadcast is active the pill shows the live target count; a click opens
 * a menu that lists the targets and offers "Stop broadcast" (#8716). When every
 * target is disconnected it becomes a warning.
 * Everything is driven off the broadcast store state from the foundation (#1955).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { currentBroadcastView, ensureBroadcastSubscribed } from "@/store/broadcastBridge";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import { TooltipProvider } from "@/components/ui";
import { BroadcastStatus } from "./BroadcastStatus";
import { openMenu } from "@/test/automationRowMenu";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";

function makeTab(id: string, overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: id === "src",
    ...overrides,
  };
}

/** Seed a single leaf panel holding the given tabs as the active group. */
function seedTabs(tabs: TerminalTab[]) {
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs, activeTabId: tabs[0]?.id ?? null };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
}

describe("BroadcastStatus (#1957)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let harness: ReturnType<typeof installBroadcastHarness>;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    harness = installBroadcastHarness();
    // Subscribe up front so a `startBroadcast` before render lands in
    // `currentBroadcastView()` synchronously (region-authoritative, #2206).
    await ensureBroadcastSubscribed();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    harness.teardown();
  });

  const render = () =>
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <BroadcastStatus />
        </TooltipProvider>
      );
    });

  const row = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
  const pill = () => container.querySelector('[data-testid="broadcast-status"]');

  it("renders nothing when broadcast is inactive", () => {
    seedTabs([makeTab("src")]);
    render();
    expect(pill()).toBeNull();
  });

  it("shows the total participating count while active with connected targets", () => {
    seedTabs([makeTab("src"), makeTab("t2"), makeTab("t3")]);
    useAppStore.getState().startBroadcast("all", "src", ["t2", "t3"]);
    render();
    const el = pill();
    expect(el).not.toBeNull();
    expect(el?.textContent).toContain("Broadcast (3 terminals)");
    expect(el?.className).not.toContain("status-bar__item--broadcast-warning");
  });

  it("shows the warning state (0/N connected) when every target is disconnected", () => {
    // No live session on any tab → getBroadcastTargetTabIds resolves to none.
    seedTabs([
      makeTab("src", { sessionId: null }),
      makeTab("t2", { sessionId: null }),
      makeTab("t3", { sessionId: null }),
    ]);
    useAppStore.getState().startBroadcast("all", "src", ["t2", "t3"]);
    render();
    const el = pill();
    expect(el).not.toBeNull();
    expect(el?.textContent).toContain("Broadcast (0/3 connected)");
    expect(el?.className).toContain("status-bar__item--broadcast-warning");
  });

  it("opens a menu of the targets on click and keeps broadcasting (#8716)", () => {
    seedTabs([makeTab("src"), makeTab("t2"), makeTab("t3", { sessionId: null })]);
    useAppStore.getState().startBroadcast("all", "src", ["t2", "t3"]);
    render();
    act(() => (pill() as HTMLButtonElement).click());
    openMenu("broadcast-status");
    expect(currentBroadcastView().active).toBe(true);
    const target = (id: string) => row(`broadcast-status-target-${id}`);
    expect(target("t2").textContent).toContain("t2");
    expect(target("t2").dataset.connected).toBe("true");
    expect(target("t3").dataset.connected).toBe("false");
    expect(target("t3").textContent).toContain("Not connected");
    expect(row("broadcast-status-stop").textContent).toBe("Stop broadcast");
  });

  it("names the scope, and Custom once a member is removed by hand (#9165)", () => {
    seedTabs([makeTab("src"), makeTab("t2"), makeTab("t3")]);
    useAppStore.getState().startBroadcast("all", "src", ["t2", "t3"]);
    render();
    openMenu("broadcast-status");
    expect(row("broadcast-status-scope").textContent).toBe(
      "Scope: All terminals in this tab group"
    );
    act(() => useAppStore.getState().removeBroadcastTargetByHand("t3"));
    expect(row("broadcast-status-scope").textContent).toBe("Scope: Custom selection");
  });

  it("stops broadcast from the menu", () => {
    seedTabs([makeTab("src"), makeTab("t2")]);
    useAppStore.getState().startBroadcast("all", "src", ["t2"]);
    render();
    expect(currentBroadcastView().active).toBe(true);

    openMenu("broadcast-status");
    act(() => row("broadcast-status-stop").click());

    expect(currentBroadcastView().active).toBe(false);
    // Re-render reflects the stopped state: the pill disappears.
    render();
    expect(pill()).toBeNull();
  });

  it("shows partial reach as connected of total in the warning tone (#9114)", () => {
    seedTabs([makeTab("src"), makeTab("t2"), makeTab("t3"), makeTab("t4", { sessionId: null })]);
    useAppStore.getState().startBroadcast("all", "src", ["t2", "t3", "t4"]);
    render();
    const el = pill();
    expect(el?.textContent).toContain("Broadcast (3/4 connected)");
    expect(el?.textContent).not.toContain("4 terminals");
    expect(el?.className).toContain("status-bar__item--broadcast-partial");
    expect(el?.className).not.toContain("status-bar__item--broadcast-warning");
  });

  it("lists the source first, marked Typing here, with each member's role badge (#9114)", () => {
    seedTabs([makeTab("t2"), makeTab("src"), makeTab("t3", { sessionId: null })]);
    useAppStore.getState().startBroadcast("all", "src", ["t2", "t3"]);
    render();
    openMenu("broadcast-status");
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="broadcast-status-target-"]'),
    ];
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      "broadcast-status-target-src",
      "broadcast-status-target-t2",
      "broadcast-status-target-t3",
    ]);
    expect(rows.map((r) => r.dataset.role)).toEqual(["source", "target", "target-offline"]);
    expect(rows[0].textContent).toContain("Typing here");
    expect(rows[2].querySelector(".broadcast-role-badge--target-offline")).not.toBeNull();
  });
});
