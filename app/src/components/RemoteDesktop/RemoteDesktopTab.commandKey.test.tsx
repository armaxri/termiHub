/**
 * The remote-desktop tab's ⌘ Command key wiring (#6930): on macOS the canvas
 * sends ⌘ as Ctrl unless the setting picks the Windows key, the toolbar says
 * so, and its Send Windows key action presses the real Windows key.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import type { RemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import { RemoteDesktopTab } from "./RemoteDesktopTab";

const hoisted = vi.hoisted(() => ({
  session: null as unknown as RemoteDesktopSession,
  commandSendsControl: undefined as boolean | undefined,
  onCaptureChange: null as ((captured: boolean) => void) | null,
}));

vi.mock("@/hooks/useRemoteDesktopSession", () => ({
  useRemoteDesktopSession: () => hoisted.session,
}));

vi.mock("./RemoteDesktopCanvas", () => ({
  RemoteDesktopCanvas: (props: {
    commandSendsControl?: boolean;
    onCaptureChange?: (captured: boolean) => void;
  }) => {
    hoisted.commandSendsControl = props.commandSendsControl;
    hoisted.onCaptureChange = props.onCaptureChange ?? null;
    return <div data-testid="remote-desktop-canvas" />;
  },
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
let restoreUa: (() => void) | null = null;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function onMac(): void {
  const ua = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
  restoreUa = () => ua.mockRestore();
}

setupSettingsRegion();

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  hoisted.commandSendsControl = undefined;
  hoisted.onCaptureChange = null;
  tabId = useAppStore
    .getState()
    .addTab(
      "Desk",
      "rdp",
      { type: "rdp", config: { host: "desk", port: 3389 } },
      { contentType: "remote-desktop" }
    );
  act(() => useAppStore.getState().setTabSessionId(tabId, SID));
  useAppStore.setState({ windowLabel: "main", sessionOwners: { [SID]: "main" } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restoreUa?.();
  restoreUa = null;
});

function render(session: RemoteDesktopSession = fakeSession()): RemoteDesktopSession {
  hoisted.session = session;
  act(() => root.render(withTooltip(<RemoteDesktopTab tabId={tabId} isVisible />)));
  act(() => hoisted.onCaptureChange?.(true));
  return session;
}

describe("RemoteDesktopTab — ⌘ Command key (#6930)", () => {
  it("sends ⌘ as Ctrl on macOS by default and says so in the toolbar", () => {
    onMac();
    seedSettings({ remoteDesktopCommandKey: undefined });
    render();
    expect(hoisted.commandSendsControl).toBe(true);
    expect(q("remote-desktop-command-hint")?.textContent).toBe("⌘ = Ctrl");
    expect(q("remote-desktop-windows-key")).not.toBeNull();
  });

  it("presses and releases the Windows key from the toolbar", () => {
    onMac();
    seedSettings({ remoteDesktopCommandKey: "ctrl" });
    const session = render();
    act(() => q("remote-desktop-windows-key")?.click());
    expect(vi.mocked(session.sendInput).mock.calls.map(([input]) => input)).toEqual([
      { kind: "key", code: "MetaLeft", pressed: true },
      { kind: "key", code: "MetaLeft", pressed: false },
    ]);
  });

  it("keeps ⌘ the Windows key when the setting says so", () => {
    onMac();
    seedSettings({ remoteDesktopCommandKey: "meta" });
    render();
    expect(hoisted.commandSendsControl).toBe(false);
    expect(q("remote-desktop-command-hint")?.textContent).toBe("⌘ = Windows key");
    expect(q("remote-desktop-windows-key")).toBeNull();
  });

  it("never maps Meta off macOS", () => {
    seedSettings({ remoteDesktopCommandKey: "ctrl" });
    render();
    expect(hoisted.commandSendsControl).toBe(false);
    expect(q("remote-desktop-command-hint")).toBeNull();
    expect(q("remote-desktop-windows-key")).toBeNull();
  });
});
