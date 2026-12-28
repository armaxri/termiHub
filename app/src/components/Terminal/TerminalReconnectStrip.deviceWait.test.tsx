/**
 * Waiting for an unplugged serial device (#7111): the strip says which device
 * it waits for and that plugging it in is the step, shows no countdown, no
 * attempt count and no Retry now, and keeps Stop reconnecting. The reason
 * leads, in at most two lines, with no agent-reattach wording (#7454).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import {
  flushSessionRegion,
  installSessionLifecycleHarness,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";
import { projectedToAutoReconnect, type ProjectedSessionLifecycle } from "@/store/sessionBridge";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { setAgentsViewForTest, EMPTY_AGENTS_VIEW } from "@/store/agentsBridge";
import type { RemoteAgentDefinition } from "@/types/connection";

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
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
  });

  async function renderWith(life: ProjectedSessionLifecycle): Promise<void> {
    harness.transport.setSession(TAB, life);
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} isActive />));
    });
    await flushSessionRegion();
  }

  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`);

  it("leads with the device and why it waits, with no countdown or attempt count", async () => {
    seedSerialTab();
    await renderWith(waitingForDevice());
    const strip = byTestId("terminal-disconnect-overlay");
    expect(strip?.querySelector(".ui-pane-notice__heading")?.textContent).toBe(
      "Waiting for ttyUSB0"
    );
    const nameId = strip?.getAttribute("aria-labelledby") ?? "";
    expect(document.getElementById(nameId)?.textContent).toBe("Waiting for ttyUSB0");
    const status = byTestId("terminal-auto-reconnect-countdown");
    expect(status?.textContent).toBe("It is not present on this computer.");
    expect(status?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(status)).toBe(PORT);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/Retrying in|Attempt \d/);
    expect(byTestId("terminal-reconnect-strip-announcement")?.textContent).toContain(
      "Waiting for ttyUSB0. It is not present on this computer."
    );
  });

  it("says it in two lines: the reason, then what happens next (#7454)", async () => {
    seedSerialTab();
    await renderWith(waitingForDevice());
    const lines = container.querySelectorAll(".ui-pane-notice__body > *");
    expect(lines).toHaveLength(2);
    expect(lines[1].textContent).toBe(
      "termiHub reopens it when you plug it back in; input is paused: keys you press now are not sent."
    );
    // The port's absence is the status line: no repeated "Last attempt" line.
    expect(byTestId("terminal-reconnect-last-attempt-reason")).toBeNull();
    const text = container.textContent ?? "";
    expect(text).not.toContain("Scrollback is kept");
    expect(text).not.toContain("however long that takes");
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

  it("names the agent for an agent-hosted serial tab, with no agent-reattach text (#7454)", async () => {
    setAgentsViewForTest({
      ...EMPTY_AGENTS_VIEW,
      remoteAgents: [{ id: "a1", name: "pi" } as RemoteAgentDefinition],
    });
    seedSerialTab(true);
    await renderWith(waitingForDevice());
    expect(container.querySelector(".ui-pane-notice__heading")?.textContent).toBe(
      "Waiting for ttyUSB0"
    );
    expect(byTestId("terminal-auto-reconnect-countdown")?.textContent).toBe(
      "It is not present on “pi”."
    );
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/remote agent reattaches|Reconnecting/);
    expect(container.querySelectorAll(".ui-pane-notice__body > *")).toHaveLength(2);
  });

  it("keeps the agent's raw reason in a closed Details, not a repeated line (#7484, #9861)", async () => {
    setAgentsViewForTest({
      ...EMPTY_AGENTS_VIEW,
      remoteAgents: [{ id: "a1", name: "pi" } as RemoteAgentDefinition],
    });
    seedSerialTab(true);
    // An agent reopening its own port reports why as the reconnect's cause.
    await renderWith({
      ...waitingForDevice(),
      reconnectError: `Serial port ${PORT} is not present.`,
    });
    expect(byTestId("terminal-disconnect-trigger-error-box")).toBeNull();
    expect(container.textContent).not.toContain("is not present.Serial port");
    // The raw reason is shown, not hidden in a tooltip (#9861): behind a
    // collapsed Details disclosure, the way a connect failure keeps its
    // technical error.
    const details = byTestId("terminal-reconnect-device-reason");
    expect(details?.textContent).toContain(`Serial port ${PORT} is not present.`);
    expect(details?.querySelector("details")?.open ?? false).toBe(false);
    // The status line's tooltip names the device's full path.
    const status = byTestId("terminal-auto-reconnect-countdown");
    expect(status?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(status)).toBe(PORT);
  });

  it("still shows a reconnect cause while it is not waiting for the device", async () => {
    seedSerialTab(true);
    await renderWith({
      ...reconnecting({ phase: "waiting", attempt: 1, delayMs: 2_000 }),
      reconnectError: "Permission denied",
    });
    expect(byTestId("terminal-disconnect-trigger-error-box")?.textContent).toBe(
      "Permission denied"
    );
  });

  it("says the remote agent when the agent is not known", async () => {
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
    seedSerialTab(true);
    await renderWith(waitingForDevice());
    expect(byTestId("terminal-auto-reconnect-countdown")?.textContent).toBe(
      "It is not present on the remote agent."
    );
  });

  it("reads an agent-hosted device drop as a device drop, not an agent reattach (#7454)", async () => {
    seedSerialTab(true);
    await renderWith({
      ...reconnecting({ phase: "waiting", attempt: 1, delayMs: 2_000 }),
      endCause: "device_gone",
    });
    const detail = byTestId("terminal-reconnect-detail")?.textContent ?? "";
    expect(detail).toBe("Waiting for ttyUSB0; input is paused: keys you press now are not sent.");
    expect(container.textContent).not.toContain("remote agent reattaches");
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
