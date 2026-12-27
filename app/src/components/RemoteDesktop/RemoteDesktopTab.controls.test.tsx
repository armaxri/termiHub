/**
 * The remote-desktop tab's controls (#5836): Abort on the waiting-for-the-
 * first-frame overlay, the toolbar shown briefly once the desktop paints,
 * where the keyboard goes, the named scale mode, and a Disconnect that
 * really disconnects.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import type { RemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import { RemoteDesktopTab, TOOLBAR_REVEAL_MS } from "./RemoteDesktopTab";

const hoisted = vi.hoisted(() => ({
  session: null as unknown as RemoteDesktopSession,
  onDimensions: null as ((w: number, h: number) => void) | null,
  onFirstFrame: null as (() => void) | null,
  onCaptureChange: null as ((captured: boolean) => void) | null,
}));

vi.mock("@/hooks/useRemoteDesktopSession", () => ({
  useRemoteDesktopSession: () => hoisted.session,
}));

vi.mock("./RemoteDesktopCanvas", () => ({
  RemoteDesktopCanvas: (props: {
    onDimensions?: (w: number, h: number) => void;
    onFirstFrame?: () => void;
    onCaptureChange?: (captured: boolean) => void;
  }) => {
    hoisted.onDimensions = props.onDimensions ?? null;
    hoisted.onFirstFrame = props.onFirstFrame ?? null;
    hoisted.onCaptureChange = props.onCaptureChange ?? null;
    return <div data-testid="remote-desktop-canvas" />;
  },
}));

vi.mock("./RemoteDesktopClipboardImage", () => ({
  RemoteDesktopClipboardImage: () => null,
}));

vi.mock("@/services/api", () => ({
  claimSession: vi.fn(() => Promise.resolve(null)),
  releaseSession: vi.fn(() => Promise.resolve(true)),
  remoteDesktopGetClipboard: vi.fn(() => Promise.resolve(null)),
  remoteDesktopFileChannel: vi.fn(() =>
    Promise.resolve({ status: "unavailable", reason: "noRoute" })
  ),
  remoteDesktopMonitorLayout: vi.fn(() => Promise.resolve([])),
}));

const SID = "rd-1";

function fakeSession(over: Partial<RemoteDesktopSession> = {}): RemoteDesktopSession {
  return {
    sessionId: SID,
    state: "active",
    reconnectAttempt: 0,
    nextAttemptAt: null,
    message: null,
    errorKind: "other",
    aborted: false,
    remoteClipboard: null,
    certPrompt: null,
    respondCert: vi.fn(),
    viewOnly: false,
    scaleMode: "fit",
    fixedResolution: true,
    multiMonitor: false,
    monitorLayoutVersion: 0,
    sendInput: vi.fn(),
    releaseInput: vi.fn(),
    resize: vi.fn(),
    sendClipboard: vi.fn(),
    remoteClipboardFiles: vi.fn(async () => []),
    bindClipboardFiles: vi.fn(async () => 0),
    reconnect: vi.fn(),
    cancelConnect: vi.fn(),
    cancelReconnect: vi.fn(),
    retryReconnectNow: vi.fn(),
    disconnect: vi.fn(),
    awaitingFirstFrame: false,
    noteFirstFrame: vi.fn(),
    noteFirstFrameTimedOut: vi.fn(),
    fullFrameError: null,
    fullFrameRequests: 0,
    requestFullFrameAgain: vi.fn(),
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;
let tabId: string;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  hoisted.onDimensions = null;
  hoisted.onFirstFrame = null;
  hoisted.onCaptureChange = null;
  tabId = useAppStore
    .getState()
    .addTab(
      "Desk",
      "vnc",
      { type: "vnc", config: { host: "desk", port: 5900 } },
      { contentType: "remote-desktop" }
    );
  act(() => useAppStore.getState().setTabSessionId(tabId, SID));
  useAppStore.setState({ windowLabel: "main", sessionOwners: { [SID]: "main" } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

async function render(session: RemoteDesktopSession = fakeSession()) {
  hoisted.session = session;
  // Async, so the tab's mount-time promises settle inside act.
  await act(async () => root.render(withTooltip(<RemoteDesktopTab tabId={tabId} isVisible />)));
}

const toolbar = () => q("remote-desktop-toolbar");

describe("RemoteDesktopTab — controls (#5836)", async () => {
  it("aborts the wait for the first frame from the waiting overlay", async () => {
    const session = fakeSession();
    await render(session);
    act(() => q("remote-desktop-first-frame-abort")?.click());
    expect(session.cancelReconnect).toHaveBeenCalledTimes(1);
    expect(session.reconnect).not.toHaveBeenCalled();
  });

  it("keeps the toolbar shown above the open clipboard panel (#6936)", async () => {
    await render();
    expect(toolbar()?.classList.contains("rd-toolbar--revealed")).toBe(false);
    act(() => q("remote-desktop-clipboard-btn")?.click());
    expect(q("remote-desktop-clipboard-panel")).not.toBeNull();
    expect(toolbar()?.classList.contains("rd-toolbar--revealed")).toBe(true);
    act(() => q("remote-desktop-clipboard-btn")?.click());
    expect(q("remote-desktop-clipboard-panel")).toBeNull();
    expect(toolbar()?.classList.contains("rd-toolbar--revealed")).toBe(false);
  });

  it("shows the toolbar on its own once the desktop paints, then hides it again", async () => {
    await render();
    expect(toolbar()?.classList.contains("rd-toolbar--revealed")).toBe(false);
    act(() => hoisted.onFirstFrame?.());
    expect(toolbar()?.classList.contains("rd-toolbar--revealed")).toBe(true);
    act(() => vi.advanceTimersByTime(TOOLBAR_REVEAL_MS + 10));
    expect(toolbar()?.classList.contains("rd-toolbar--revealed")).toBe(false);
  });

  it("says where the keyboard goes as the canvas captures and releases it", async () => {
    await render();
    const state = () => q("remote-desktop-release-hint")?.getAttribute("data-state");
    expect(state()).toBe("released");
    act(() => hoisted.onCaptureChange?.(true));
    expect(state()).toBe("captured");
    act(() => hoisted.onCaptureChange?.(false));
    expect(state()).toBe("released");
  });

  it("names the scale mode and switches to the one picked from its menu (#8477)", async () => {
    await render(fakeSession({ scaleMode: "fit", fixedResolution: true }));
    const scale = q("remote-desktop-scale");
    expect(scale?.textContent).toBe("Fit to tab");
    expect(scale?.getAttribute("aria-label")).toBe("Scaling: Fit to tab");
    act(() => {
      scale?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const pixel = document.querySelector<HTMLElement>('[data-testid="remote-desktop-scale-pixel"]');
    act(() => pixel?.click());
    expect(q("remote-desktop-scale")?.textContent).toBe("1:1 pixel");
  });

  it("offers Exit full screen once the desktop fills the screen (#8477)", async () => {
    await render();
    const fullscreen = () => q("remote-desktop-fullscreen");
    expect(fullscreen()?.getAttribute("aria-label")).toBe("Full screen");
    const surface = q("remote-desktop-tab");
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => surface,
    });
    try {
      act(() => document.dispatchEvent(new Event("fullscreenchange")));
      expect(fullscreen()?.getAttribute("aria-label")).toBe("Exit full screen");
      expect(fullscreen()?.getAttribute("aria-pressed")).toBe("true");
    } finally {
      Object.defineProperty(document, "fullscreenElement", {
        configurable: true,
        get: () => null,
      });
    }
    act(() => document.dispatchEvent(new Event("fullscreenchange")));
    expect(fullscreen()?.getAttribute("aria-label")).toBe("Full screen");
  });

  it("disconnects from the toolbar without dialling again", async () => {
    const session = fakeSession();
    await render(session);
    act(() => q("remote-desktop-disconnect")?.click());
    expect(session.disconnect).toHaveBeenCalledTimes(1);
    expect(session.reconnect).not.toHaveBeenCalled();
  });
});
