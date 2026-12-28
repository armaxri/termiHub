/**
 * The connect card's slow hint and retry wording (#8642): the hint is worded
 * for what the connect waits on and stays away while an image pull reports
 * progress; the agent spawn's retry loop offers Stop reconnecting, like every
 * other reconnecting surface.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";
import {
  beginConnectAttempt,
  clearConnectProgress,
  recordConnectProgress,
} from "@/store/connectProgressBridge";
import {
  connecting,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";

vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  ChevronRight: () => null,
  RefreshCw: () => null,
  Loader2: () => null,
  X: () => null,
  Check: () => null,
  Clock: () => null,
  Copy: () => null,
}));
vi.mock("./ConnectTypeIcon", () => ({ ConnectTypeIcon: () => null }));
vi.mock("@/components/NetworkTools/networkToolIcon", () => ({ networkToolIcon: () => () => null }));

const TAB_ID = "tab-slow";
const PANEL_ID = "panel-test";
const SECOND = 1000;

// The connect flag comes from the projected `session-lifecycle` region (#2205).
const harness = installSessionLifecycleHarness();

function resetStore() {
  useAppStore.setState({
    terminalConnectDeadline: {},
    terminalSpawnErrors: {},
    terminalSpawnErrorKinds: {},
    terminalAutoRetryCount: {},
    terminalAutoRetryNextAt: {},
    terminalWaitingForAgent: {},
    terminalRetryCounters: {},
  });
}

describe("TerminalConnectionOverlay — slow hint and retry wording (#8642)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const slowHint = () =>
    container.querySelector("[data-testid='terminal-connection-slow-hint']")?.textContent ?? null;
  const render = (sessionType: string, viaAgent = false) =>
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
          sessionType={sessionType}
          viaAgent={viaAgent}
        />
      );
    });
  const startConnecting = async (sessionType: string, viaAgent = false) => {
    beginConnectAttempt(TAB_ID, `${TAB_ID}:0`);
    harness.transport.setSession(TAB_ID, connecting());
    render(sessionType, viaAgent);
    await flushSessionRegion();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    clearConnectProgress(TAB_ID);
    container.remove();
    vi.useRealTimers();
  });

  it("blames the host for a slow SSH connect", async () => {
    await startConnecting("ssh");
    advance(19 * SECOND);
    expect(slowHint()).toBeNull();
    advance(2 * SECOND);
    expect(slowHint()).toMatch(/the host may be slow to respond or unreachable/);
  });

  it("shows no host hint for a slow local shell", async () => {
    await startConnecting("local");
    advance(25 * SECOND);
    expect(slowHint()).toBeNull();
    expect(container.textContent).not.toContain("host may be slow");
  });

  it("says the distribution is starting for a slow WSL start", async () => {
    await startConnecting("wsl");
    advance(21 * SECOND);
    expect(slowHint()).toMatch(/distribution is starting/);
    expect(slowHint()).not.toMatch(/host/);
  });

  it("shows no slow hint while an image pull reports progress", async () => {
    await startConnecting("docker");
    for (let i = 1; i <= 8; i++) {
      advance(5 * SECOND);
      act(() =>
        recordConnectProgress({
          connectId: `${TAB_ID}:0`,
          stage: "pullImage",
          status: `Downloading · ${i} of 9 layers`,
        })
      );
    }
    // 40 s in and still downloading: no hint.
    expect(slowHint()).toBeNull();
    // The pull stops reporting: after the window the runtime is named, not a host.
    advance(11 * SECOND);
    expect(slowHint()).toMatch(/container runtime may be slow/);
  });

  it("offers Stop reconnecting and Retry now in the retry loop, with no slow hint", () => {
    useAppStore.setState({
      terminalAutoRetryCount: { [TAB_ID]: 2 },
      terminalSpawnErrors: { [TAB_ID]: "session limit reached" },
    });
    render("ssh", true);
    advance(60 * SECOND);
    const stop = container.querySelector("[data-testid='terminal-connection-abort-btn']");
    expect(stop?.textContent).toBe("Stop reconnecting");
    expect(container.textContent).not.toContain("Abort");
    expect(
      container.querySelector("[data-testid='terminal-connection-retry-now-btn']")?.textContent
    ).toBe("Retry now");
    expect(slowHint()).toBeNull();
    // The announcement says reconnecting, matching the button.
    expect(container.textContent).toContain("Reconnecting to my-server…");
  });

  it("keeps Abort for a first connect", async () => {
    await startConnecting("ssh");
    expect(
      container.querySelector("[data-testid='terminal-connection-abort-btn']")?.textContent
    ).toBe("Abort");
  });
});
