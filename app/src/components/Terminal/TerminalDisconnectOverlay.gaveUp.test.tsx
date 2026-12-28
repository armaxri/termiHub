/**
 * A terminal whose reconnect loop spent its budget says so in the shared
 * auto-reconnect note (#9544): "termiHub tried N times and stopped", the
 * same line the remote desktop's ended state shows.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { withTooltip } from "@/test/tooltip";
import {
  failed,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import type { ProjectedSessionLifecycle } from "@/store/sessionBridge";
import { reconnectGaveUpAttempts } from "@/store/useSessionLifecycle";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";

const TAB = "tab-gave-up";
const GAVE_UP = "[data-testid='terminal-disconnect-reconnect-gave-up']";
const OFF = "[data-testid='terminal-disconnect-auto-reconnect-off']";

function seedSshTab() {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: TAB,
    sessionId: "sess-1",
    title: "web",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "web", username: "me" } },
    panelId: leafId,
    isActive: true,
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

/** The backend's fold of a spent budget: `failed`, its loop in `gaveup`. */
function gaveUp(attempt: number): ProjectedSessionLifecycle {
  return {
    ...failed("Reconnect failed: connection refused"),
    endCause: "io_error",
    reconnect: { phase: "gaveup", attempt, delayMs: 0 },
  };
}

describe("TerminalDisconnectOverlay — a spent reconnect budget (#9544)", () => {
  const harness = installSessionLifecycleHarness();
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seedSshTab();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderWith(life: ProjectedSessionLifecycle): Promise<HTMLElement> {
    harness.transport.setSession(TAB, life);
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} isActive />));
    });
    await flushSessionRegion();
    return container.querySelector<HTMLElement>("[data-testid='terminal-disconnect-overlay']")!;
  }

  it("says how often termiHub tried, once, in the shared note", async () => {
    const strip = await renderWith(gaveUp(10));
    expect(container.querySelector(GAVE_UP)?.textContent).toBe(
      "termiHub tried 10 times and stopped."
    );
    expect(strip.textContent).not.toContain("All reconnect attempts were exhausted.");
    expect(container.querySelector(OFF)).toBeNull();
  });

  it("a single attempt reads as once", async () => {
    await renderWith(gaveUp(1));
    expect(container.querySelector(GAVE_UP)?.textContent).toBe("termiHub tried once and stopped.");
  });

  it("a failure with no spent loop keeps the generic sentence and no count", async () => {
    const strip = await renderWith({ ...failed("boom"), endCause: "io_error" });
    expect(container.querySelector(GAVE_UP)).toBeNull();
    expect(strip.textContent).toContain("All reconnect attempts were exhausted.");
  });
});

describe("reconnectGaveUpAttempts (#9544)", () => {
  it("counts only a loop that gave up on a failed session", () => {
    expect(reconnectGaveUpAttempts(gaveUp(10))).toBe(10);
    expect(reconnectGaveUpAttempts(undefined)).toBeUndefined();
    expect(reconnectGaveUpAttempts(failed("boom"))).toBeUndefined();
    // A user's Stop rests disconnected: never a spent budget.
    expect(
      reconnectGaveUpAttempts({ ...gaveUp(4), status: "disconnected", endReason: "user" })
    ).toBeUndefined();
    expect(reconnectGaveUpAttempts(gaveUp(0))).toBeUndefined();
  });
});
