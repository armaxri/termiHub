/**
 * Live remote clipboard in the open panel (#4836): a server-side copy the
 * backend pushes while the panel stays open lands in the draft without
 * reopening, and never clobbers a draft the user is typing — that change
 * waits behind a "The remote copied new text" notice with a "Use it" action.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import type { RemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import { remoteDesktopGetClipboard } from "@/services/api";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "sonner";
import { toast as toastLayer } from "@/components/ui/Toast/toast";
import { RemoteDesktopTab } from "./RemoteDesktopTab";

const hoisted = vi.hoisted(() => ({
  session: null as unknown as RemoteDesktopSession,
}));

vi.mock("@/hooks/useRemoteDesktopSession", () => ({
  useRemoteDesktopSession: () => hoisted.session,
}));

vi.mock("./RemoteDesktopCanvas", () => ({
  RemoteDesktopCanvas: () => (
    <canvas className="rd-canvas__surface" tabIndex={0} data-testid="remote-desktop-canvas" />
  ),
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

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

const SID = "rd-clip-push";

function fakeSession(
  remoteClipboard: string | null,
  over: Partial<RemoteDesktopSession> = {}
): RemoteDesktopSession {
  return {
    sessionId: SID,
    state: "active",
    reconnectAttempt: 0,
    nextAttemptAt: null,
    message: null,
    errorKind: "other",
    aborted: false,
    remoteClipboard,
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
    sendClipboard: vi.fn(async () => ({ sent: true as const })),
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

beforeEach(() => {
  // The mocked sonner never closes a toast, so the toast layer still holds the
  // last test's: clear it, or a repeat folds into that one as "×2" (#9228).
  toastLayer.dismiss();
  vi.clearAllMocks();
  useAppStore.setState(useAppStore.getInitialState());
  vi.mocked(remoteDesktopGetClipboard).mockResolvedValue("on open");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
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

const byTestId = <T extends HTMLElement = HTMLElement>(id: string) =>
  container.querySelector<T>(`[data-testid='${id}']`);

const draft = () => byTestId<HTMLTextAreaElement>("remote-desktop-clipboard-text")?.value;

/** Render with the session's current remote clipboard. */
function render(remoteClipboard: string | null, over: Partial<RemoteDesktopSession> = {}) {
  hoisted.session = fakeSession(remoteClipboard, over);
  act(() => root.render(withTooltip(<RemoteDesktopTab tabId={tabId} isVisible />)));
}

/** Open the clipboard panel and let its open-time pull settle. */
async function openPanel() {
  const toggle = byTestId<HTMLButtonElement>("remote-desktop-clipboard-btn");
  if (!toggle) throw new Error("clipboard toggle not rendered");
  await act(async () => {
    toggle.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Type `value` into the panel's textarea like a user would. */
function type(value: string) {
  const ta = byTestId<HTMLTextAreaElement>("remote-desktop-clipboard-text");
  if (!ta) throw new Error("clipboard textarea not rendered");
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    "value"
  )!.set!;
  act(() => {
    setter.call(ta, value);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("RemoteDesktopTab — live remote clipboard (#4836)", () => {
  it("updates the open panel when the server copies, without reopening", async () => {
    render(null);
    await openPanel();
    expect(draft()).toBe("on open");
    expect(remoteDesktopGetClipboard).toHaveBeenCalledTimes(1);

    // The backend pushes a server-side copy while the panel stays open.
    render("copied on the server");
    expect(draft()).toBe("copied on the server");
    render("copied again");
    expect(draft()).toBe("copied again");
    // No re-pull: the update arrived by push.
    expect(remoteDesktopGetClipboard).toHaveBeenCalledTimes(1);
    expect(byTestId("remote-desktop-clipboard-changed")).toBeNull();
  });

  it("does not clobber a typed draft; the change waits behind a 'Use it' notice", async () => {
    render(null);
    await openPanel();
    type("my unsent draft");

    render("copied on the server");
    expect(draft()).toBe("my unsent draft");
    const notice = byTestId("remote-desktop-clipboard-changed");
    expect(notice?.textContent).toContain("The remote copied new text");
    expect(notice?.getAttribute("role")).toBe("status");

    // A newer remote copy replaces the pending one, still not the draft.
    render("newer server copy");
    expect(draft()).toBe("my unsent draft");

    act(() => byTestId<HTMLButtonElement>("remote-desktop-clipboard-apply")?.click());
    expect(draft()).toBe("newer server copy");
    expect(byTestId("remote-desktop-clipboard-changed")).toBeNull();

    // Applied, the draft is in sync again: the next push lands directly.
    render("after apply");
    expect(draft()).toBe("after apply");
  });

  it("sending the draft clears the edit state, so the echo and later pushes land", async () => {
    render(null);
    await openPanel();
    type("to send");
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-send")?.click();
      await Promise.resolve();
    });
    expect(hoisted.session.sendClipboard).toHaveBeenCalledWith("to send");

    // The backend's echo of the send, then a later server copy.
    render("to send");
    expect(draft()).toBe("to send");
    render("server copy");
    expect(draft()).toBe("server copy");
    expect(byTestId("remote-desktop-clipboard-changed")).toBeNull();
  });
});

describe("RemoteDesktopTab — Send to remote reports the real outcome (#6927)", () => {
  async function send() {
    await act(async () => {
      byTestId<HTMLButtonElement>("remote-desktop-clipboard-send")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("confirms in the open panel once the send is confirmed, not in a toast (#9887)", async () => {
    render(null);
    await openPanel();
    type("hello");
    await send();
    expect(byTestId("remote-desktop-clipboard-text-status")?.textContent).toBe(
      "Text sent to remote"
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows an error with the reason when this window does not control the session", async () => {
    render(null, {
      sendClipboard: vi.fn(async () => ({
        sent: false as const,
        reason: "This window does not control the session.",
      })),
    });
    await openPanel();
    type("hello");
    await send();
    expect(toast.success).not.toHaveBeenCalled();
    expect(byTestId("remote-desktop-clipboard-text-status")?.textContent).toBe("");
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't send the text to remote",
      expect.objectContaining({ description: "This window does not control the session." })
    );
    // The unsent draft stays marked as edited: a server copy waits behind "Use it".
    render("server copy", { sendClipboard: hoisted.session.sendClipboard });
    expect(draft()).toBe("hello");
    expect(byTestId("remote-desktop-clipboard-changed")).not.toBeNull();
  });

  it("offers no Send to remote in a view-only session", async () => {
    render(null, { viewOnly: true });
    await openPanel();
    expect(byTestId("remote-desktop-clipboard-panel")).not.toBeNull();
    expect(byTestId("remote-desktop-clipboard-send")).toBeNull();
  });
});

describe("RemoteDesktopTab — local clipboard to the remote on canvas focus (#6927)", () => {
  beforeEach(() => {
    vi.mocked(readText).mockReset();
    vi.mocked(readText).mockResolvedValue("copied locally");
  });

  async function focusCanvas() {
    await act(async () => {
      byTestId("remote-desktop-canvas")?.focus();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
  }

  async function blurCanvas() {
    await act(async () => {
      byTestId("remote-desktop-canvas")?.blur();
      await Promise.resolve();
    });
  }

  it("pushes the local clipboard once, and again only after it changed", async () => {
    render(null);
    await focusCanvas();
    expect(readText).toHaveBeenCalledTimes(1);
    expect(hoisted.session.sendClipboard).toHaveBeenCalledWith("copied locally");

    await blurCanvas();
    await focusCanvas();
    expect(hoisted.session.sendClipboard).toHaveBeenCalledTimes(1);

    vi.mocked(readText).mockResolvedValue("copied again");
    await blurCanvas();
    await focusCanvas();
    expect(hoisted.session.sendClipboard).toHaveBeenLastCalledWith("copied again");
    expect(hoisted.session.sendClipboard).toHaveBeenCalledTimes(2);
  });

  it("does not bounce a remote copy back to the remote", async () => {
    render("from the remote");
    vi.mocked(readText).mockResolvedValue("from the remote");
    await focusCanvas();
    expect(hoisted.session.sendClipboard).not.toHaveBeenCalled();
  });

  it("retries a send that did not happen on the next focus", async () => {
    const sendClipboard = vi
      .fn<RemoteDesktopSession["sendClipboard"]>()
      .mockResolvedValueOnce({ sent: false, reason: "boom" })
      .mockResolvedValue({ sent: true });
    render(null, { sendClipboard });
    await focusCanvas();
    await blurCanvas();
    await focusCanvas();
    expect(sendClipboard).toHaveBeenCalledTimes(2);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("never reads the local clipboard while Clipboard sync is off", async () => {
    tabId = useAppStore
      .getState()
      .addTab(
        "Mock RD",
        "mock-remote-desktop",
        { type: "mock-remote-desktop", config: { host: "mock.local", clipboardSync: false } },
        { contentType: "remote-desktop" }
      );
    act(() => useAppStore.getState().setTabSessionId(tabId, SID));
    render(null);
    await focusCanvas();
    expect(readText).not.toHaveBeenCalled();
    expect(hoisted.session.sendClipboard).not.toHaveBeenCalled();
  });

  it("never reads the local clipboard in a view-only session", async () => {
    render(null, { viewOnly: true });
    await focusCanvas();
    expect(readText).not.toHaveBeenCalled();
  });

  it("never reads the local clipboard while another window controls the session", async () => {
    useAppStore.setState({ sessionOwners: { [SID]: "win-2" } });
    render(null);
    await focusCanvas();
    expect(readText).not.toHaveBeenCalled();
  });
});
