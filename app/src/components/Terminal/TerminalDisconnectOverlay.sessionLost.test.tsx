import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { setSessionTransportForTest, stopSessionSubscription } from "@/store/sessionBridge";
import {
  connected,
  FakeSessionTransport,
  sessionLost,
} from "@/test/sessionLifecycleRegionTestHarness";

// Stub lucide-react icons used in the overlay. The dropped-link glyph the
// session-lost variant draws (WifiOff) renders a marker, so its test can see it.
vi.mock("lucide-react", async (importOriginal) => ({
  // The real glyphs the shared maps (MEANING_ICONS) import, then the stubs.
  ...(await importOriginal<typeof import("lucide-react")>()),
  RotateCcw: () => null,
  PanelBottom: () => null,
  ChevronsRight: () => null,
  Code: () => null,
  RadioTower: () => null,
  MonitorCloud: () => null,
  Activity: () => null,
  Stethoscope: () => null,
  Signal: () => null,
  FileClock: () => null,
  ChartColumn: () => null,
  Usb: () => null,
  WifiOff: () => <svg data-glyph="wifi-off" />,
  RefreshCw: () => null,
  X: () => null,
  OctagonX: () => null,
  TriangleAlert: () => null,
  Loader2: () => null,
  CheckCircle2: () => null,
  Unplug: () => null,
  Plus: () => null,
}));

const TAB = "tab-1";

/** Flush the bridge's async subscribe + fan-out so the projected snapshot lands. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("TerminalDisconnectOverlay — session-lost variant (#2512)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let transport: FakeSessionTransport;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    transport = new FakeSessionTransport();
    setSessionTransportForTest(transport);
    useAppStore.setState({
      terminalViewMode: {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    stopSessionSubscription();
    setSessionTransportForTest(null);
  });

  it("renders the session-lost notice with the backend error from the region", async () => {
    transport.setSession(TAB, sessionLost("the live agent session could not be recovered"));

    act(() => root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} />)));
    await flush();

    expect(transport.subscribeCount).toBeGreaterThan(0);
    const body = container.querySelector("[data-testid='terminal-session-lost']");
    expect(body).not.toBeNull();
    expect(body?.textContent).toContain("Session lost");
    const errorBox = container.querySelector("[data-testid='terminal-session-lost-error-box']");
    expect(errorBox?.textContent).toContain("could not be recovered");
    // The explicit "start new shell" action is offered; no auto-reconnect.
    expect(
      container.querySelector("[data-testid='terminal-session-lost-new-shell-btn']")
    ).not.toBeNull();
  });

  it("renders the notice without an error box when the region carries no message", async () => {
    transport.setSession(TAB, sessionLost());

    act(() => root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} />)));
    await flush();

    expect(container.querySelector("[data-testid='terminal-session-lost']")).not.toBeNull();
    expect(container.querySelector("[data-testid='terminal-session-lost-error-box']")).toBeNull();
  });

  it("draws the terminal's dropped-link icon, not Disconnect's unplug (#8275)", async () => {
    transport.setSession(TAB, sessionLost());

    act(() => root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} />)));
    await flush();

    const notice = container.querySelector("[data-testid='terminal-disconnect-overlay']");
    expect(notice?.querySelector("[data-glyph='wifi-off']")).not.toBeNull();
  });

  it("'start new shell' triggers startFreshShellForTab for the tab", async () => {
    const startFreshShellForTab = vi.fn();
    useAppStore.setState({ startFreshShellForTab });
    transport.setSession(TAB, sessionLost("gone"));

    act(() => root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} />)));
    await flush();

    const btn = container.querySelector<HTMLButtonElement>(
      "[data-testid='terminal-session-lost-new-shell-btn']"
    );
    expect(btn).not.toBeNull();
    act(() => btn!.click());

    expect(startFreshShellForTab).toHaveBeenCalledWith(TAB);
  });

  it("does not render the session-lost variant for a non-lost (connected) session", async () => {
    transport.setSession(TAB, connected());

    act(() => root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} />)));
    await flush();

    // The exited tab still shows the standard disconnect overlay, but not the
    // session-lost variant.
    expect(container.querySelector("[data-testid='terminal-session-lost']")).toBeNull();
    expect(
      container.querySelector("[data-testid='terminal-session-lost-new-shell-btn']")
    ).toBeNull();
  });
});
