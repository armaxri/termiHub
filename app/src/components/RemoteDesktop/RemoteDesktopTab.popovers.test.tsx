/**
 * One toolbar popover at a time (#9767): Files and Clipboard are separate
 * dialogs that overlap in a narrow tab, so opening one closes the other, from
 * the toolbar buttons and from the palette and bound keys (#9545) alike. The
 * clipboard draft survives (it lives in tab state), and focus moves into the
 * popover that just opened.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { flushAsync } from "@/test/flushAsync";
import { paneSessionControls } from "@/services/paneSessionControls";
import type { RemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import type { RemoteDesktopFileChannel } from "@/types/generated/RemoteDesktopFileChannel";
import { RemoteDesktopTab } from "./RemoteDesktopTab";

const hoisted = vi.hoisted(() => ({
  session: null as unknown as RemoteDesktopSession,
}));

vi.mock("@/hooks/useRemoteDesktopSession", () => ({
  useRemoteDesktopSession: () => hoisted.session,
}));

vi.mock("./RemoteDesktopCanvas", () => ({
  RemoteDesktopCanvas: () => <div data-testid="remote-desktop-canvas" />,
}));

vi.mock("./RemoteDesktopClipboardImage", () => ({
  RemoteDesktopClipboardImage: () => null,
}));

const READY: RemoteDesktopFileChannel = {
  status: "ready",
  channel: { kind: "ssh", host: "tiger-box", user: "arne", sameHost: true },
  agentId: null,
  defaultDir: "/home/arne/Desktop",
};

vi.mock("@/services/api", () => ({
  claimSession: vi.fn(() => Promise.resolve(null)),
  releaseSession: vi.fn(() => Promise.resolve(true)),
  remoteDesktopGetClipboard: vi.fn(() => Promise.resolve(null)),
  remoteDesktopMonitorLayout: vi.fn(() => Promise.resolve([])),
  remoteDesktopFileChannel: vi.fn(() => Promise.resolve(READY)),
  sessionListFiles: vi.fn(() => Promise.resolve([])),
}));

const SID = "rd-1";

function fakeSession(): RemoteDesktopSession {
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
    fixedResolution: false,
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

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`);
const filesShown = () => q("remote-desktop-files") !== null;
const clipboardShown = () => q("remote-desktop-clipboard-panel") !== null;
const pressed = (id: string) => q(id)?.getAttribute("aria-pressed");

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  tabId = useAppStore
    .getState()
    .addTab(
      "VNC tiger-box",
      "vnc",
      { type: "vnc", config: { host: "tiger-box" } },
      { contentType: "remote-desktop" }
    );
  act(() => useAppStore.getState().setTabSessionId(tabId, SID));
  useAppStore.setState({ windowLabel: "main", sessionOwners: { [SID]: "main" } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render() {
  hoisted.session = fakeSession();
  act(() => root.render(withTooltip(<RemoteDesktopTab tabId={tabId} isVisible />)));
  await flushAsync();
}

async function click(id: string) {
  act(() => q(id)?.click());
  await flushAsync();
}

describe("RemoteDesktopTab — one toolbar popover at a time (#9767)", () => {
  it("opening Files closes Clipboard, and the reverse", async () => {
    await render();
    await click("remote-desktop-clipboard-btn");
    expect(clipboardShown()).toBe(true);

    await click("remote-desktop-files-btn");
    expect(filesShown()).toBe(true);
    expect(clipboardShown()).toBe(false);
    expect(pressed("remote-desktop-files-btn")).toBe("true");
    expect(pressed("remote-desktop-clipboard-btn")).toBe("false");

    await click("remote-desktop-clipboard-btn");
    expect(clipboardShown()).toBe(true);
    expect(filesShown()).toBe(false);
    expect(pressed("remote-desktop-clipboard-btn")).toBe("true");
    expect(pressed("remote-desktop-files-btn")).toBe("false");
  });

  it("moves focus into the popover that just opened", async () => {
    await render();
    await click("remote-desktop-clipboard-btn");
    await click("remote-desktop-files-btn");
    expect(document.activeElement).toBe(q("remote-desktop-files"));
    await click("remote-desktop-clipboard-btn");
    expect(document.activeElement).toBe(q("remote-desktop-clipboard-panel"));
  });

  it("keeps the toolbar shown across the switch", async () => {
    await render();
    const revealed = () =>
      q("remote-desktop-toolbar")?.classList.contains("rd-toolbar--revealed") ?? false;
    await click("remote-desktop-clipboard-btn");
    await click("remote-desktop-files-btn");
    expect(revealed()).toBe(true);
    await click("remote-desktop-files-close");
    expect(filesShown()).toBe(false);
    expect(clipboardShown()).toBe(false);
    expect(revealed()).toBe(false);
  });

  it("keeps the clipboard draft when Files closes the Clipboard popover", async () => {
    await render();
    await click("remote-desktop-clipboard-btn");
    const text = q("remote-desktop-clipboard-text") as HTMLTextAreaElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(text, "draft to keep");
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("remote-desktop-files-btn");
    expect(clipboardShown()).toBe(false);
    await click("remote-desktop-clipboard-btn");
    expect((q("remote-desktop-clipboard-text") as HTMLTextAreaElement).value).toBe("draft to keep");
  });

  it("follows the same rule from the palette and bound keys (#9545)", async () => {
    await render();
    const toolbar = () => paneSessionControls(tabId)!.toolbar!()!;
    act(() => toolbar().toggleClipboard());
    await flushAsync();
    act(() => toolbar().toggleFiles!());
    await flushAsync();
    expect(filesShown()).toBe(true);
    expect(clipboardShown()).toBe(false);
    act(() => toolbar().toggleClipboard());
    await flushAsync();
    expect(clipboardShown()).toBe(true);
    expect(filesShown()).toBe(false);
  });
});
