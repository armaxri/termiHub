/**
 * #8644: "Taken over" is the shared session strip (#8040), not a centred hero
 * over dimmed scrollback. Both take-over variants render the one pane notice,
 * with Reclaim primary, Close tab secondary and the same dismiss "x" as every
 * other session notice.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalEvictedOverlay, TerminalWindowEvictedOverlay } from "./TerminalEvictedOverlay";
import { withTooltip } from "@/test/tooltip";
import { layoutState } from "@/test/layoutState";
import { useAppStore } from "@/store/appStore";
import { setSessionTransportForTest, stopSessionSubscription } from "@/store/sessionBridge";
import { evicted, FakeSessionTransport } from "@/test/sessionLifecycleRegionTestHarness";
import { getAllLeaves } from "@/utils/panelTree";
import { t } from "@/i18n/catalog";
import { setWorkflowRunViewForTest } from "@/store/workflowRunBridge";

const TAB = "tab-1";

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("taken over is the shared session strip (#8644)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let transport: FakeSessionTransport;
  const originalCloseTab = useAppStore.getState().closeTab;

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    transport = new FakeSessionTransport();
    setSessionTransportForTest(transport);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    stopSessionSubscription();
    setSessionTransportForTest(null);
    useAppStore.setState({ closeTab: originalCloseTab });
  });

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`);

  async function renderDesktop(isActive = true): Promise<void> {
    act(() => root.render(withTooltip(<TerminalEvictedOverlay tabId={TAB} isActive={isActive} />)));
    await flush();
  }

  function renderWindow(tabId = TAB, isActive = true): void {
    act(() =>
      root.render(
        withTooltip(
          <TerminalWindowEvictedOverlay
            tabId={tabId}
            sessionId="sess-1"
            controllingWindowName="Window 2"
            isActive={isActive}
          />
        )
      )
    );
  }

  it.each([
    ["desktop", "Taken over by another termiHub"],
    ["window", "Taken over by another window"],
  ])("the %s take-over is a pane notice with no scrim", async (variant, heading) => {
    transport.setSession(TAB, evicted());
    if (variant === "desktop") await renderDesktop();
    else renderWindow();

    const strip = q("terminal-evicted-overlay");
    expect(strip?.classList.contains("ui-pane-notice")).toBe(true);
    expect(strip?.getAttribute("data-variant")).toBe("evicted");
    expect(strip?.getAttribute("data-cause")).toBe(variant);
    expect(strip?.querySelector(".ui-pane-notice__heading")?.textContent).toContain(heading);
    // The old hero drew a dimming overlay over the scrollback.
    expect(container.querySelector(".terminal-disconnect-overlay")).toBeNull();
    expect(container.querySelector(".content-overlay")).toBeNull();
    expect(q("terminal-evicted-reclaim-btn")?.textContent).toBe("Reclaim");
    expect(q("terminal-evicted-close-btn")?.textContent).toBe("Close tab");
  });

  it("the window variant's copy comes from the catalog", () => {
    renderWindow();
    expect(q("terminal-evicted-overlay")?.textContent).toContain(
      t("terminal.windowEvicted.detail").replace("{window}", "Window 2")
    );
    expect(q("terminal-evicted-overlay")?.textContent).toContain(t("terminal.evicted.paused"));
  });

  // #8696: the sentence says how to get the session back in the verb of the
  // button that does it, so the reader never has to map "take it back" onto
  // "Reclaim". Read through the accessible name and description, as a screen
  // reader would.
  it.each(["desktop", "window"])(
    "the %s take-over's sentence uses the Reclaim button's verb",
    async (variant) => {
      transport.setSession(TAB, evicted());
      if (variant === "desktop") await renderDesktop();
      else renderWindow();

      const button = q("terminal-evicted-reclaim-btn")!;
      const verb = button.textContent!.trim();
      expect(verb).toBe("Reclaim");
      const strip = q("terminal-evicted-overlay")!;
      const described = (strip.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      const sentence = described || strip.textContent!;
      expect(sentence).toContain(`until you ${verb.toLowerCase()} it.`);
      expect(sentence.toLowerCase()).not.toContain("take it back");
    }
  );

  it.each(["desktop", "window"])(
    "the %s take-over dismisses with the shared session-notice label",
    async (variant) => {
      transport.setSession(TAB, evicted());
      if (variant === "desktop") await renderDesktop();
      else renderWindow();

      const dismiss = q("terminal-evicted-dismiss-btn");
      expect(dismiss?.getAttribute("aria-label")).toBe("Dismiss and view scrollback");
      act(() => dismiss!.click());
      expect(q("terminal-evicted-overlay")).toBeNull();
    }
  );

  it("a dismissed strip comes back when the tab is shown again", () => {
    renderWindow(TAB, true);
    act(() => q("terminal-evicted-dismiss-btn")!.click());
    expect(q("terminal-evicted-overlay")).toBeNull();

    renderWindow(TAB, false);
    renderWindow(TAB, true);
    expect(q("terminal-evicted-overlay")).not.toBeNull();
  });

  /** A local tab whose session `sess-wb` another window took over. */
  function seedWindowEvictedTab(): { tabId: string; panelId: string } {
    useAppStore.getState().addTab("Build Box", "local");
    const panel = getAllLeaves(layoutState().rootPanel)[0];
    const tabId = panel.tabs[0].id;
    useAppStore.getState().setTabSessionId(tabId, "sess-wb");
    useAppStore.setState({ isSessionWindowEvicted: (sid) => sid === "sess-wb" });
    return { tabId, panelId: panel.id };
  }

  it("Close tab closes a taken-over tab at once: it ends nothing (#9027)", () => {
    const { tabId, panelId } = seedWindowEvictedTab();
    const closeTab = vi.fn();
    useAppStore.setState({ closeTab });

    renderWindow(tabId);
    act(() => q("terminal-evicted-close-btn")!.click());

    expect(closeTab).toHaveBeenCalledWith(tabId, panelId);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
  });

  it("Close tab takes the tab X's one close decision: a running automation asks (#9027)", () => {
    const { tabId } = seedWindowEvictedTab();
    const closeTab = vi.fn();
    useAppStore.setState({ closeTab });
    const run = {
      runId: "r1",
      workflowId: "w1",
      workflowName: "Deploy",
      tabId,
      label: null,
      total: 5,
      completed: 1,
    };
    setWorkflowRunViewForTest({ run, runs: [run], output: null });

    renderWindow(tabId);
    act(() => q("terminal-evicted-close-btn")!.click());
    setWorkflowRunViewForTest({ run: null, output: null });

    expect(closeTab).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "tab",
      tabId,
      automation: "“Deploy” (step 2 of 5)",
      keeps: "window",
    });
  });

  it("Close tab on a tab this window controls asks the live-session confirm, as the X does", () => {
    useAppStore.getState().addTab("Build Box", "local");
    const tabId = getAllLeaves(layoutState().rootPanel)[0].tabs[0].id;
    const closeTab = vi.fn();
    useAppStore.setState({ closeTab });

    renderWindow(tabId);
    act(() => q("terminal-evicted-close-btn")!.click());

    expect(closeTab).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({ kind: "tab", tabId });
  });
});
