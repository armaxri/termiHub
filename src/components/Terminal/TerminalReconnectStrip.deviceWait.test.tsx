/**
 * Waiting for an unplugged serial device (#7111): the strip says which device
 * it waits for and that plugging it in is the step, shows no countdown, no
 * attempt count and no Retry now, and keeps Stop reconnecting.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { withTooltip } from "@/test/tooltip";
import {
  flushSessionRegion,
  installSessionLifecycleHarness,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";
import { projectedToAutoReconnect, type ProjectedSessionLifecycle } from "@/store/sessionBridge";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { connectionVerb } from "@/utils/connectionStateCopy";

const TAB = "tab-device-wait";
const PORT = "/dev/ttyUSB0";

function seedSerialTab(viaAgent = false) {
  const leafId = layoutState().rootPanel.id;
  const config: TerminalTab["config"] = viaAgent
    ? { type: "remote-session", config: { agentId: "a1", sessionType: "serial", port: PORT } }
    : { type: "serial", config: { port: PORT, baudRate: 115200 } };
  const tab: TerminalTab = {
    id: TAB,
    sessionId: "sess-1",
    title: "board",
    connectionType: config.type,
    contentType: "terminal",
    config,
    panelId: leafId,
    isActive: true,
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

/** The region's record of a loop that waits for the device. */
function waitingForDevice(attempt = 0): ProjectedSessionLifecycle {
  return {
    ...reconnecting({ phase: "waiting", attempt, delayMs: 0 }),
    lastAttemptError: `Serial port ${PORT} is not present.`,
    waitingForDevice: PORT,
  };
}

describe("projectedToAutoReconnect — device wait (#7111)", () => {
  it("carries the port while waiting", () => {
    expect(projectedToAutoReconnect(waitingForDevice(), 1_000)?.waitingForDevice).toBe(PORT);
  });

  it("leaves it out of a plain backoff window and an attempt", () => {
    const plain = reconnecting({ phase: "waiting", attempt: 1, delayMs: 2_000 });
    expect(projectedToAutoReconnect(plain, 0)).not.toHaveProperty("waitingForDevice");
    const running = {
      ...reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 }),
      waitingForDevice: PORT,
    };
    expect(projectedToAutoReconnect(running, 0)).not.toHaveProperty("waitingForDevice");
  });
});

describe("reconnect strip — waiting for the device (#7111)", () => {
  const harness = installSessionLifecycleHarness();
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderWith(life: ProjectedSessionLifecycle): Promise<void> {
    harness.transport.setSession(TAB, life);
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} isActive />));
    });
    await flushSessionRegion();
  }

  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`);

  it("names the device and asks to plug it in, with no countdown or attempt count", async () => {
    seedSerialTab();
    await renderWith(waitingForDevice());
    const status = byTestId("terminal-auto-reconnect-countdown");
    expect(status?.textContent).toBe("Waiting for ttyUSB0 — plug it in");
    expect(status?.getAttribute("title")).toBe(PORT);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/Retrying in|Attempt \d/);
    expect(text).toContain("It reconnects as soon as the device is back");
    expect(byTestId("terminal-reconnect-after-last")?.textContent).not.toMatch(/After attempt/);
    expect(byTestId("terminal-reconnect-strip-announcement")?.textContent).toContain(
      "Waiting for ttyUSB0 — plug it in."
    );
  });

  it("offers Stop reconnecting and no Retry now", async () => {
    seedSerialTab();
    await renderWith(waitingForDevice(3));
    const stop = byTestId("terminal-auto-reconnect-cancel-btn") as HTMLButtonElement;
    expect(stop.textContent).toBe(connectionVerb("stopReconnecting"));
    expect(byTestId("terminal-auto-reconnect-retry-now-btn")).toBeNull();
    act(() => stop.click());
    expect(
      harness.transport.dispatched.some(
        (i) =>
          i.kind === "session.cancelReconnect" &&
          (i.payload as { sessionId: string }).sessionId === TAB
      )
    ).toBe(true);
  });

  it("says the same for an agent-hosted serial tab", async () => {
    seedSerialTab(true);
    await renderWith(waitingForDevice());
    expect(byTestId("terminal-auto-reconnect-countdown")?.textContent).toBe(
      "Waiting for ttyUSB0 — plug it in"
    );
  });

  it("goes back to the countdown once a real open error backs off", async () => {
    seedSerialTab();
    await renderWith(waitingForDevice());
    await renderWith({
      ...reconnecting({ phase: "waiting", attempt: 1, delayMs: 2_000 }),
      lastAttemptError: "Serial port /dev/ttyUSB0 could not be opened: busy",
    });
    expect(byTestId("terminal-auto-reconnect-countdown")?.textContent).toMatch(
      /^Retrying in \ds · Attempt 2 of 10$/
    );
  });
});
