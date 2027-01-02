/**
 * Scale-mode cycling on a graphical tab: a dynamic session cycles
 * Fit → 1:1 → Match Window, while a fixed-resolution session only toggles
 * Fit ↔ 1:1 — it scales the canvas locally and never enters Match Window (the
 * mode that asks the remote to resize).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import type { RemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import type { ScaleMode } from "@/types/remoteDesktop";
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

function render(fixedResolution: boolean, scaleMode: ScaleMode = "fit") {
  hoisted.session = fakeSession(fixedResolution, scaleMode);
  act(() => root.render(withTooltip(<RemoteDesktopTab tabId={tabId} isVisible />)));
}

const canvasMode = () =>
  container.querySelector("[data-testid='remote-desktop-canvas']")?.getAttribute("data-scale-mode");

/** Open the toolbar's scaling menu (#8477) and return its rows. */
function openScaleMenu(): HTMLElement[] {
  const btn = container.querySelector<HTMLButtonElement>("[data-testid='remote-desktop-scale']");
  if (!btn) throw new Error("scale button not rendered");
  act(() => {
    btn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
}

/** Pick each scale mode from the scaling menu in turn, recording the canvas's mode. */
function pick(labels: string[]): Array<string | null | undefined> {
  return labels.map((label) => {
    const row = openScaleMenu().find((r) => r.textContent === label);
    if (!row) throw new Error(`no ${label} row`);
    act(() => row.click());
    return canvasMode();
  });
}

describe("RemoteDesktopTab — scaling menu (#8477)", () => {
  it("offers Fit, 1:1 and Match Window for a dynamic session", () => {
    render(false);
    expect(canvasMode()).toBe("fit");
    expect(openScaleMenu().map((r) => r.textContent)).toEqual([
      "Fit to tab",
      "1:1 pixel",
      "Resize remote to tab",
    ]);
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    expect(pick(["1:1 pixel", "Resize remote to tab", "Fit to tab"])).toEqual([
      "pixel",
      "match",
      "fit",
    ]);
  });

  it("offers only Fit and 1:1 for a fixed-resolution session", () => {
    render(true);
    expect(canvasMode()).toBe("fit");
    expect(openScaleMenu().map((r) => r.textContent)).toEqual(["Fit to tab", "1:1 pixel"]);
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    expect(pick(["1:1 pixel", "Fit to tab"])).toEqual(["pixel", "fit"]);
    expect(hoisted.scaleModes).not.toContain("match");
  });

  it("never hands the canvas Match Window for a fixed session", () => {
    // Defensive: even if the session reported "match", the tab scales locally.
    render(true, "match");
    expect(canvasMode()).toBe("fit");
    expect(hoisted.scaleModes).not.toContain("match");
  });
});
