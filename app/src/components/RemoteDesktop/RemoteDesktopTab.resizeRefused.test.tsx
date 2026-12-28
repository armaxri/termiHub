/**
 * A server that refused to resize (#9768): the session records it, and the tab
 * stops claiming Match window. The canvas scales the desktop as Fit does, the
 * toolbar names Fit with the warning mark, and Match window is off with the
 * reason in the toolbar and for the palette and bound keys (#9545).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import type { RemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import type { ScaleMode } from "@/types/remoteDesktop";
import { paneSessionControls } from "@/services/paneSessionControls";
import { RemoteDesktopTab } from "./RemoteDesktopTab";

const hoisted = vi.hoisted(() => ({
  session: null as unknown as RemoteDesktopSession,
  scaleModes: [] as string[],
}));

vi.mock("@/hooks/useRemoteDesktopSession", () => ({
  useRemoteDesktopSession: () => hoisted.session,
}));

vi.mock("./RemoteDesktopCanvas", () => ({
  RemoteDesktopCanvas: (props: { scaleMode: string }) => {
    hoisted.scaleModes.push(props.scaleMode);
    return <div data-testid="remote-desktop-canvas" data-scale-mode={props.scaleMode} />;
  },
}));

vi.mock("@/services/api", () => ({
  claimSession: vi.fn(() => Promise.resolve(null)),
  releaseSession: vi.fn(() => Promise.resolve(true)),
  remoteDesktopGetClipboard: vi.fn(() => Promise.resolve(null)),
  remoteDesktopFileChannel: vi.fn(() =>
    Promise.resolve({ status: "unavailable", reason: "noRoute" })
  ),
}));

const SID = "rd-1";

function fakeSession(fixedResolution: boolean, scaleMode: ScaleMode): RemoteDesktopSession {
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
    scaleMode,
    fixedResolution,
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
  };
}

let container: HTMLDivElement;
let root: Root;
let tabId: string;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  hoisted.scaleModes.length = 0;
  tabId = useAppStore
    .getState()
    .addTab(
      "Mock RD",
      "mock-remote-desktop",
      { type: "mock-remote-desktop", config: { host: "mock.local" } },
      { contentType: "remote-desktop" }
    );
  act(() => useAppStore.getState().setTabSessionId(tabId, SID));
  useAppStore.setState({ windowLabel: "main", sessionOwners: { [SID]: "main" } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(scaleMode: ScaleMode, resizeRefused: { reason: string } | null) {
  hoisted.session = { ...fakeSession(false, scaleMode), resizeRefused };
  act(() => root.render(withTooltip(<RemoteDesktopTab tabId={tabId} isVisible />)));
}

const canvasMode = () =>
  container.querySelector("[data-testid='remote-desktop-canvas']")?.getAttribute("data-scale-mode");

const REASON = "This server can't change its screen size.";
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`);

describe("RemoteDesktopTab — a server that refused to resize (#9768)", () => {
  it("scales as Fit and says so, with the warning mark", () => {
    render("match", { reason: REASON });
    expect(canvasMode()).toBe("fit");
    expect(q("remote-desktop-scale")?.getAttribute("data-scale-mode")).toBe("fit");
    expect(q("remote-desktop-scale-warning")).not.toBeNull();
  });

  it("gives the palette's Match window the same reason", () => {
    render("match", { reason: REASON });
    const toolbar = paneSessionControls(tabId)!.toolbar!()!;
    expect(toolbar.scaleOffReasons).toEqual({ match: REASON });
  });

  it("follows the tab again once the refusal is cleared (a reconnect)", () => {
    render("match", { reason: REASON });
    render("match", null);
    expect(canvasMode()).toBe("match");
    expect(q("remote-desktop-scale-warning")).toBeNull();
    expect(paneSessionControls(tabId)!.toolbar!()!.scaleOffReasons).toEqual({});
  });
});
