/**
 * Tests for {@link useRemoteDesktopSession} — the protocol-blind hook that owns
 * one graphical remote-desktop session (#1680). It drives the mock backend
 * through the generic `remote_desktop_*` commands and `remote-desktop-*` events,
 * exercising the shared lifecycle: connecting → active → resize → view-only →
 * reconnect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import {
  CLIPBOARD_NOT_CONTROLLING,
  CLIPBOARD_VIEW_ONLY,
  useRemoteDesktopSession,
  type ClipboardSendOutcome,
  type RemoteDesktopSession,
} from "./useRemoteDesktopSession";
import { remoteDesktopDispatcher } from "@/services/remoteDesktopDispatcher";
import {
  remoteDesktopConnect,
  remoteDesktopCancelConnect,
  remoteDesktopDisconnect,
  remoteDesktopResize,
  remoteDesktopSendInput,
  remoteDesktopReleaseInput,
  remoteDesktopSendClipboard,
  remoteDesktopRemoteClipboardFiles,
  remoteDesktopBindClipboardFiles,
  remoteDesktopCertDecision,
  remoteDesktopPendingCertPrompt,
  remoteDesktopRequestFullFrame,
  remoteDesktopSetMonitorLayout,
  remoteDesktopRetryReconnectNow,
} from "@/services/api";
import { clock } from "@/utils/clock";
import {
  hasHeldGraphicalSecret,
  holdGraphicalSecretUntilConnected,
} from "@/utils/graphicalSecretOnceConnected";
import { availableMonitors, getCurrentWindow, primaryMonitor } from "@tauri-apps/api/window";
import type {
  RemoteClipboardFile,
  RemoteDesktopStatePayload,
  RemoteDesktopCertPromptPayload,
} from "@/types/remoteDesktop";

const hoisted = vi.hoisted(() => ({
  stateCbs: [] as Array<(p: unknown) => void>,
  clipCbs: [] as Array<(p: unknown) => void>,
  certCbs: [] as Array<(p: unknown) => void>,
}));

vi.mock("@/services/api", () => ({
  remoteDesktopConnect: vi.fn(() => Promise.resolve("rd-1")),
  remoteDesktopCancelConnect: vi.fn(() => Promise.resolve(true)),
  remoteDesktopDisconnect: vi.fn(() => Promise.resolve()),
  remoteDesktopResize: vi.fn(() => Promise.resolve()),
  remoteDesktopSendInput: vi.fn(() => Promise.resolve()),
  remoteDesktopReleaseInput: vi.fn(() => Promise.resolve()),
  remoteDesktopSendClipboard: vi.fn(() => Promise.resolve(true)),
  remoteDesktopGetClipboard: vi.fn(() => Promise.resolve(null)),
  remoteDesktopRemoteClipboardFiles: vi.fn(() => Promise.resolve([])),
  remoteDesktopBindClipboardFiles: vi.fn(() => Promise.resolve(0)),
  remoteDesktopCertDecision: vi.fn(() => Promise.resolve()),
  remoteDesktopPendingCertPrompt: vi.fn(() => Promise.resolve(null)),
  remoteDesktopRequestFullFrame: vi.fn(() => Promise.resolve()),
  remoteDesktopSetMonitorLayout: vi.fn(() => Promise.resolve()),
  remoteDesktopRetryReconnectNow: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/events", () => ({
  onRemoteDesktopState: (cb: (p: unknown) => void) => {
    hoisted.stateCbs.push(cb);
    return Promise.resolve(() => {});
  },
  onRemoteDesktopClipboard: (cb: (p: unknown) => void) => {
    hoisted.clipCbs.push(cb);
    return Promise.resolve(() => {});
  },
  onRemoteDesktopCertPrompt: (cb: (p: unknown) => void) => {
    hoisted.certCbs.push(cb);
    return Promise.resolve(() => {});
  },
}));

// The resize-refusal notice (#3463) is a toast; stub only the toast hub.
vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

// Preserve the real module (incl. fireAndForget) and stub only the DEBUG logger,
// so the hook's fireAndForget teardown calls remain real functions.
vi.mock("@/utils/frontendLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/frontendLog")>()),
  frontendLog: vi.fn(),
}));

const mockedConnect = vi.mocked(remoteDesktopConnect);
const mockedCancelConnect = vi.mocked(remoteDesktopCancelConnect);
const mockedDisconnect = vi.mocked(remoteDesktopDisconnect);
const mockedResize = vi.mocked(remoteDesktopResize);
const mockedSendInput = vi.mocked(remoteDesktopSendInput);
const mockedReleaseInput = vi.mocked(remoteDesktopReleaseInput);
const mockedSendClipboard = vi.mocked(remoteDesktopSendClipboard);
const mockedRemoteClipboardFiles = vi.mocked(remoteDesktopRemoteClipboardFiles);
const mockedBindClipboardFiles = vi.mocked(remoteDesktopBindClipboardFiles);
const mockedCertDecision = vi.mocked(remoteDesktopCertDecision);
const mockedPendingCertPrompt = vi.mocked(remoteDesktopPendingCertPrompt);
const mockedRequestFullFrame = vi.mocked(remoteDesktopRequestFullFrame);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  mockedConnect.mockResolvedValue("rd-1");
  mockedPendingCertPrompt.mockResolvedValue(null);
  hoisted.stateCbs.length = 0;
  hoisted.clipCbs.length = 0;
  hoisted.certCbs.length = 0;
  // The dispatcher registers its global listeners once per lifetime; start each
  // test with fresh ones so they land in the just-cleared mock arrays.
  remoteDesktopDispatcher.destroy();
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(async () => {
  act(() => root.unmount());
  // The session hook defers its on-unmount disconnect to a microtask (the
  // StrictMode mount→unmount→mount guard). Drain microtasks here so every
  // deferred close is attributed to (and cleared with) the test that scheduled
  // it, rather than bleeding into a later test's `remoteDesktopDisconnect` call
  // count and tripping a "must NOT be torn down" assertion (#1904).
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  container.remove();
});

/** Add a remote-desktop tab and return its id. */
function addTab(viewOnly = false, extra: Record<string, unknown> = {}): string {
  return useAppStore.getState().addTab(
    "Mock RD",
    "mock-remote-desktop",
    {
      type: "mock-remote-desktop",
      config: { host: "mock.local", viewOnly, scaleMode: "fit", ...extra },
    },
    { contentType: "remote-desktop" }
  );
}

/**
 * Hydrate a graphical tab handed off from another window (#1904) and return its
 * id — the same path `moveTabToWindow` drives on the destination side. The tab
 * carries a live `sessionId` plus the `pendingScrollbackReplay` move marker.
 */
function addMovedInTab(sessionId = "rd-moved"): string {
  act(() =>
    useAppStore.getState().hydrateHandoffTab({
      tab: {
        sessionId,
        title: "Moved RD",
        connectionType: "mock-remote-desktop",
        contentType: "remote-desktop",
        config: { type: "mock-remote-desktop", config: { host: "mock.local", scaleMode: "fit" } },
      },
    })
  );
  const tab = useAppStore
    .getState()
    .getAllPanels()
    .flatMap((l) => l.tabs)
    .find((t) => t.sessionId === sessionId);
  if (!tab) throw new Error("moved-in tab not hydrated");
  return tab.id;
}

/** Render the hook onto a closure so assertions read its latest value. */
function renderSession(tabId: string): { get: () => RemoteDesktopSession } {
  let latest: RemoteDesktopSession | null = null;
  function Probe() {
    latest = useRemoteDesktopSession(tabId);
    return null;
  }
  act(() => root.render(<Probe />));
  return {
    get: () => {
      if (!latest) throw new Error("hook not rendered");
      return latest;
    },
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function dispatchState(partial: Partial<RemoteDesktopStatePayload>) {
  const payload: RemoteDesktopStatePayload = {
    session_id: "rd-1",
    state: "active",
    reconnect_attempt: 0,
    ...partial,
  };
  act(() => hoisted.stateCbs.forEach((cb) => cb(payload)));
}

describe("useRemoteDesktopSession", () => {
  it("connects on mount with the tab's type and settings", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    expect(h.get().state).toBe("connecting");

    await flush();

    expect(mockedConnect).toHaveBeenCalledOnce();
    expect(mockedConnect).toHaveBeenCalledWith(
      "mock-remote-desktop",
      {
        host: "mock.local",
        viewOnly: false,
        scaleMode: "fit",
      },
      undefined,
      expect.stringMatching(new RegExp(`^${tabId}:`))
    );
    expect(h.get().sessionId).toBe("rd-1");
  });

  it("names the saved connection the tab was opened from (#4205)", async () => {
    const tabId = useAppStore
      .getState()
      .addTab(
        "Mock RD",
        "mock-remote-desktop",
        { type: "mock-remote-desktop", config: { host: "mock.local" } },
        { contentType: "remote-desktop", connectionId: "Lab/pi-desktop" }
      );
    renderSession(tabId);

    await flush();

    expect(mockedConnect).toHaveBeenCalledWith(
      "mock-remote-desktop",
      { host: "mock.local" },
      "Lab/pi-desktop",
      expect.any(String)
    );
  });

  describe("connect cancellation (#4298)", () => {
    /** Make the next connect hang until the test settles it. */
    function pendingConnect() {
      let resolve!: (id: string) => void;
      let reject!: (err: unknown) => void;
      mockedConnect.mockImplementationOnce(
        () =>
          new Promise<string>((res, rej) => {
            resolve = res;
            reject = rej;
          })
      );
      return {
        resolve: (id: string) => resolve(id),
        reject: (err: unknown) => reject(err),
      };
    }

    function connectIdOfCall(n = 0): string {
      const id = mockedConnect.mock.calls[n][3];
      if (typeof id !== "string") throw new Error("connect carried no connect id");
      return id;
    }

    it("gives every connect attempt its own connect id", async () => {
      const tabId = addTab();
      const h = renderSession(tabId);
      await flush();
      act(() => h.get().reconnect());
      await flush();

      expect(mockedConnect).toHaveBeenCalledTimes(2);
      expect(connectIdOfCall(0)).not.toBe(connectIdOfCall(1));
    });

    it("Cancel while connecting aborts the backend connect and rests on closed", async () => {
      const pending = pendingConnect();
      const tabId = addTab();
      const h = renderSession(tabId);
      await flush();
      expect(h.get().state).toBe("connecting");

      act(() => h.get().cancelConnect());
      expect(mockedCancelConnect).toHaveBeenCalledWith(connectIdOfCall());
      expect(h.get().state).toBe("closed");
      // Marked as the user's abort, so the overlay says "Connection aborted" (#5377).
      expect(h.get().aborted).toBe(true);
      expect(h.get().message).toBeNull();

      // The aborted connect rejects; the user's cancel is not a failure.
      pending.reject("Connection failed: Connection cancelled");
      await flush();
      expect(h.get().state).toBe("closed");
      expect(h.get().message).toBeNull();
      expect(h.get().sessionId).toBeNull();
    });

    it("disconnects a session whose connect finished just as it was cancelled", async () => {
      const pending = pendingConnect();
      const tabId = addTab();
      const h = renderSession(tabId);
      await flush();

      act(() => h.get().cancelConnect());
      pending.resolve("rd-late");
      await flush();

      expect(mockedDisconnect).toHaveBeenCalledWith("rd-late");
      expect(h.get().state).toBe("closed");
      expect(h.get().sessionId).toBeNull();
    });

    it("Reconnect after a cancel connects fresh", async () => {
      pendingConnect();
      const tabId = addTab();
      const h = renderSession(tabId);
      await flush();
      act(() => h.get().cancelConnect());

      act(() => h.get().reconnect());
      await flush();

      expect(mockedConnect).toHaveBeenCalledTimes(2);
      expect(h.get().state).toBe("active");
      expect(h.get().aborted).toBe(false);
      expect(h.get().sessionId).toBe("rd-1");
    });

    it("closing the tab while connecting cancels the connect", async () => {
      pendingConnect();
      const tabId = addTab();
      renderSession(tabId);
      await flush();

      act(() => root.render(<></>));
      expect(mockedCancelConnect).toHaveBeenCalledWith(connectIdOfCall());
    });

    it("a timed-out connect shows connectFailed with the backend message", async () => {
      mockedConnect.mockRejectedValueOnce(
        "Connection failed: Connection to 10.0.0.5 timed out after 30s."
      );
      const tabId = addTab();
      const h = renderSession(tabId);
      await flush();

      expect(h.get().state).toBe("connectFailed");
      expect(h.get().message).toContain("timed out after 30s");
      expect(mockedCancelConnect).not.toHaveBeenCalled();
    });

    it("Cancel after the connect resolved does nothing", async () => {
      const tabId = addTab();
      const h = renderSession(tabId);
      await flush();
      expect(h.get().state).toBe("active");

      act(() => h.get().cancelConnect());
      expect(mockedCancelConnect).not.toHaveBeenCalled();
      expect(h.get().state).toBe("active");
    });
  });

  it("keeps authFailed when the first connect is rejected as an auth failure (#3390)", async () => {
    mockedConnect.mockRejectedValueOnce("[thub-code:auth_failed] Authentication failed");
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    expect(h.get().state).toBe("authFailed");
    expect(h.get().errorKind).toBe("auth");
    expect(h.get().message).toBe("Authentication failed");
  });

  it("types a rejected connect from its backend error code (#5377)", async () => {
    mockedConnect.mockRejectedValueOnce({ code: "refused", message: "os error 61" });
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    expect(h.get().state).toBe("connectFailed");
    expect(h.get().errorKind).toBe("refused");
    expect(h.get().aborted).toBe(false);
  });

  it("types an authFailed state event as an auth failure (#5377)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({ state: "authFailed", reconnect_attempt: 0, message: "NLA rejected" });
    expect(h.get().errorKind).toBe("auth");
    dispatchState({ state: "connectFailed", reconnect_attempt: 0, message: "gone" });
    expect(h.get().errorKind).toBe("other");
  });

  it.each([
    ["refused", "refused"],
    ["unreachable", "unreachable"],
    ["dns", "dns"],
    ["timeout", "timeout"],
    ["auth_failed", "auth"],
  ] as const)("types a connectFailed state event from its %s code (#5380)", async (code, kind) => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({
      state: "connectFailed",
      reconnect_attempt: 0,
      message: "RDP TCP connect to h:3389 failed: os detail",
      code,
    });
    expect(h.get().state).toBe("connectFailed");
    expect(h.get().errorKind).toBe(kind);
    expect(h.get().message).toBe("RDP TCP connect to h:3389 failed: os detail");
  });

  it("keeps an unknown or missing state-event code generic (#5380)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({ state: "connectFailed", reconnect_attempt: 0, code: "io" });
    expect(h.get().errorKind).toBe("other");
    dispatchState({ state: "connectFailed", reconnect_attempt: 0, code: "refused" });
    expect(h.get().errorKind).toBe("refused");
    // A later state without a code resets the kind.
    dispatchState({ state: "connectFailed", reconnect_attempt: 0 });
    expect(h.get().errorKind).toBe("other");
  });

  it("reports connectFailed for a non-auth first-connect error", async () => {
    mockedConnect.mockRejectedValueOnce("Connection failed: refused");
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    expect(h.get().state).toBe("connectFailed");
    expect(h.get().message).toBe("Connection failed: refused");
  });

  it("is active once connect resolves, though its active event fired before the id (#4017)", async () => {
    let resolveConnect: (id: string) => void = () => {};
    mockedConnect.mockReturnValueOnce(new Promise<string>((r) => (resolveConnect = r)));
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    // The backend emits connecting → authenticating → active inside the connect.
    dispatchState({ state: "connecting" });
    dispatchState({ state: "authenticating" });
    dispatchState({ state: "active" });
    expect(h.get().state).toBe("connecting");

    await act(async () => resolveConnect("rd-1"));
    await flush();
    expect(h.get().sessionId).toBe("rd-1");
    expect(h.get().state).toBe("active");
  });

  it("is not active while the helper still dials or signs in (#6062)", async () => {
    let resolveConnect: (id: string) => void = () => {};
    mockedConnect.mockReturnValueOnce(new Promise<string>((r) => (resolveConnect = r)));
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({ state: "connecting" });
    await act(async () => resolveConnect("rd-1"));
    await flush();
    expect(h.get().sessionId).toBe("rd-1");
    expect(h.get().state).toBe("connecting");
    act(() => dispatchState({ state: "authenticating" }));
    expect(h.get().state).toBe("authenticating");
    act(() => dispatchState({ state: "active" }));
    expect(h.get().state).toBe("active");
  });

  it("aborts a session that still signs in, after the connect returned (#6062)", async () => {
    let resolveConnect: (id: string) => void = () => {};
    mockedConnect.mockReturnValueOnce(new Promise<string>((r) => (resolveConnect = r)));
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({ state: "authenticating" });
    await act(async () => resolveConnect("rd-1"));
    await flush();
    act(() => h.get().cancelConnect());
    expect(mockedDisconnect).toHaveBeenCalledWith("rd-1");
    expect(h.get().state).toBe("closed");
    expect(h.get().aborted).toBe(true);
  });

  it("falls back to active when no lifecycle event was seen before connect resolved (#4017)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    expect(h.get().state).toBe("active");
  });

  it("keeps a state that followed active while the connect was resolving (#4017)", async () => {
    let resolveConnect: (id: string) => void = () => {};
    mockedConnect.mockReturnValueOnce(new Promise<string>((r) => (resolveConnect = r)));
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    dispatchState({ state: "active" });
    dispatchState({ state: "reconnecting", reconnect_attempt: 1 });
    // Another tab's session is not this tab's state.
    dispatchState({ session_id: "rd-other", state: "connectFailed" });

    await act(async () => resolveConnect("rd-1"));
    await flush();
    expect(h.get().state).toBe("reconnecting");
    expect(h.get().reconnectAttempt).toBe(1);
  });

  it("reflects lifecycle state events: active → resizing → reconnecting", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    dispatchState({ state: "active" });
    expect(h.get().state).toBe("active");

    dispatchState({ state: "resizing" });
    expect(h.get().state).toBe("resizing");

    dispatchState({ state: "reconnecting", reconnect_attempt: 2 });
    expect(h.get().state).toBe("reconnecting");
    expect(h.get().reconnectAttempt).toBe(2);
  });

  it("keeps when the waiting reconnect re-dials, and Retry now ends the wait (#9388)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({ state: "active" });
    const before = clock.now();

    dispatchState({
      state: "reconnecting",
      reconnect_attempt: 2,
      next_attempt_in_ms: 4_000,
      message: "connection refused",
    });
    const at = h.get().nextAttemptAt;
    expect(at).not.toBeNull();
    expect(at! - before).toBeGreaterThanOrEqual(4_000);
    expect(at! - clock.now()).toBeLessThanOrEqual(4_000);
    // While reconnecting, the message is why the last attempt failed.
    expect(h.get().message).toBe("connection refused");

    act(() => h.get().retryReconnectNow());
    expect(vi.mocked(remoteDesktopRetryReconnectNow)).toHaveBeenCalledWith("rd-1");
    expect(h.get().nextAttemptAt).toBeNull();

    // Any other state carries no next attempt.
    dispatchState({ state: "reconnecting", reconnect_attempt: 3, next_attempt_in_ms: 8_000 });
    expect(h.get().nextAttemptAt).not.toBeNull();
    dispatchState({ state: "active" });
    expect(h.get().nextAttemptAt).toBeNull();
  });

  it("reports the session state to the store, keyed by tab (#7112)", async () => {
    const tabId = addTab();
    renderSession(tabId);
    await flush();

    dispatchState({ state: "active" });
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBe("active");

    dispatchState({ state: "reconnecting", reconnect_attempt: 1 });
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBe("reconnecting");

    dispatchState({ state: "serverClosed" });
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBe("serverClosed");

    // The pane unmounts: the tab no longer reports a state.
    act(() => root.render(<div />));
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBeUndefined();
  });

  it("reports a session whose first frame timed out as failed, keeping its own state (#8261)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({ state: "active" });
    const sid = h.get().sessionId;
    expect(sid).not.toBeNull();

    act(() => h.get().noteFirstFrameTimedOut(sid));
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBe("connectFailed");
    // The tab's own overlays still follow the live session.
    expect(h.get().state).toBe("active");

    // A timeout noted for another session does not mark this one.
    act(() => h.get().noteFirstFrameTimedOut("rd-other"));
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBe("active");

    // A reconnect while timed out reports the reconnect, not a failure.
    act(() => h.get().noteFirstFrameTimedOut(sid));
    dispatchState({ state: "reconnecting", reconnect_attempt: 1 });
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBe("reconnecting");

    act(() => h.get().noteFirstFrameTimedOut(null));
    dispatchState({ state: "active" });
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBe("active");
  });

  it("keeps the reported state across a React StrictMode remount (#7112)", async () => {
    const tabId = addTab();
    function Probe() {
      useRemoteDesktopSession(tabId);
      return null;
    }
    act(() =>
      root.render(
        <StrictMode>
          <Probe />
        </StrictMode>
      )
    );
    await flush();
    expect(useAppStore.getState().remoteDesktopStates[tabId]).toBeDefined();
  });

  it("forwards input when not view-only", async () => {
    const tabId = addTab(false);
    const h = renderSession(tabId);
    await flush();
    act(() => h.get().sendInput({ kind: "key", code: "KeyA", pressed: true }));
    expect(mockedSendInput).toHaveBeenCalledWith("rd-1", {
      kind: "key",
      code: "KeyA",
      pressed: true,
    });
  });

  it("sends input in order: a key never overtakes the Ctrl press before it", async () => {
    // ⌘C on macOS goes out as Ctrl down, C down, C up in one tick. Separate
    // async invokes could reach the backend in any order, so the next input
    // waits until the one in flight has settled (nightly 48721981783).
    const tabId = addTab(false);
    const h = renderSession(tabId);
    await flush();
    let settle = () => {};
    mockedSendInput.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        })
    );
    act(() => {
      h.get().sendInput({ kind: "key", code: "ControlLeft", pressed: true });
      h.get().sendInput({ kind: "key", code: "KeyC", pressed: true });
      h.get().sendInput({ kind: "key", code: "KeyC", pressed: false });
      h.get().releaseInput();
    });
    expect(mockedSendInput).toHaveBeenCalledOnce();
    expect(mockedReleaseInput).not.toHaveBeenCalled();
    settle();
    await flush();
    expect(mockedSendInput.mock.calls.map(([, e]) => e)).toEqual([
      { kind: "key", code: "ControlLeft", pressed: true },
      { kind: "key", code: "KeyC", pressed: true },
      { kind: "key", code: "KeyC", pressed: false },
    ]);
    expect(mockedReleaseInput).toHaveBeenCalledWith("rd-1");
  });

  it("releases held input on the remote while this window controls it (#3402)", async () => {
    const tabId = addTab(false);
    const h = renderSession(tabId);
    await flush();
    act(() => h.get().releaseInput());
    expect(mockedReleaseInput).toHaveBeenCalledWith("rd-1");
  });

  it("sends no release while view-only (#3402)", async () => {
    const tabId = addTab(true);
    const h = renderSession(tabId);
    await flush();
    act(() => h.get().releaseInput());
    expect(mockedReleaseInput).not.toHaveBeenCalled();
  });

  it("suppresses input when view-only", async () => {
    const tabId = addTab(true);
    const h = renderSession(tabId);
    await flush();
    expect(h.get().viewOnly).toBe(true);
    act(() => h.get().sendInput({ kind: "pointer", x: 1, y: 2, buttons: 1 }));
    expect(mockedSendInput).not.toHaveBeenCalled();
  });

  it("requests a resize in pixels, with the display scale (#6928)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    act(() => h.get().resize(1280, 960, 200));
    expect(mockedResize).toHaveBeenCalledWith("rd-1", 1280, 960, 200);
  });

  it("surfaces a refused remote resize once per session (#3463)", async () => {
    const refused = {
      code: "internal",
      message: "The VNC desktop was not resized: resizing is prohibited.",
    };
    mockedResize.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    act(() => h.get().resize(640, 480));
    await flush();
    act(() => h.get().resize(800, 600));
    await flush();
    expect(mockedResize).toHaveBeenCalledTimes(2);
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith(
      "Remote desktop not resized",
      expect.objectContaining({
        description:
          "This server doesn't allow its screen size to change. " +
          "termiHub scales the desktop to fit the tab instead.",
      })
    );
  });

  describe("a refused remote resize stays on the session (#9768)", () => {
    const PROHIBITED = {
      code: "internal",
      message:
        "The VNC desktop was not resized: the server does not allow clients to resize the desktop.",
    };
    const UNSUPPORTED = {
      code: "internal",
      message:
        "This VNC server does not support resizing the desktop from the client " +
        "(RFB ExtendedDesktopSize). Keeping 1024x768 and scaling it locally.",
    };

    async function refused(error: unknown) {
      mockedResize.mockRejectedValueOnce(error);
      const tabId = addTab();
      const h = renderSession(tabId);
      await flush();
      expect(h.get().resizeRefused ?? null).toBeNull();
      act(() => h.get().resize(640, 480));
      await flush();
      return h;
    }

    it("records the refusal with a plain-language reason", async () => {
      const h = await refused(UNSUPPORTED);
      expect(h.get().resizeRefused).toEqual({
        reason: "This server can't change its screen size.",
      });
    });

    it("gives the toast the same plain reason as the scaling menu (#9889)", async () => {
      const h = await refused(UNSUPPORTED);
      const description =
        "This server can't change its screen size. " +
        "termiHub scales the desktop to fit the tab instead.";
      expect(toast.info).toHaveBeenCalledWith(
        "Remote desktop not resized",
        expect.objectContaining({ description })
      );
      expect(description).toContain(h.get().resizeRefused?.reason ?? "missing");
      expect(JSON.stringify(vi.mocked(toast.info).mock.calls)).not.toMatch(
        /RFB|ExtendedDesktopSize/
      );
    });

    it("says when the server does not allow it", async () => {
      const h = await refused(PROHIBITED);
      expect(h.get().resizeRefused).toEqual({
        reason: "This server doesn't allow its screen size to change.",
      });
    });

    it("clears it when the session reconnects", async () => {
      const h = await refused(PROHIBITED);
      dispatchState({ state: "reconnecting", reconnect_attempt: 1 });
      expect(h.get().resizeRefused ?? null).toBeNull();
    });

    it("clears it when a later resize goes through", async () => {
      const h = await refused(UNSUPPORTED);
      act(() => h.get().resize(800, 600));
      await flush();
      expect(h.get().resizeRefused ?? null).toBeNull();
    });

    it("keeps it when an older request resolves after the refusal", async () => {
      let resolveOld: () => void = () => {};
      mockedResize
        .mockReturnValueOnce(new Promise<void>((r) => (resolveOld = r)))
        .mockRejectedValueOnce(PROHIBITED);
      const tabId = addTab();
      const h = renderSession(tabId);
      await flush();
      act(() => h.get().resize(640, 480));
      act(() => h.get().resize(800, 600));
      await flush();
      await act(async () => resolveOld());
      await flush();
      expect(h.get().resizeRefused).not.toBeNull();
    });
  });

  it("sends clipboard and reflects remote clipboard events", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    let outcome: ClipboardSendOutcome | undefined;
    await act(async () => {
      outcome = await h.get().sendClipboard("hello");
    });
    expect(mockedSendClipboard).toHaveBeenCalledWith("rd-1", "hello");
    expect(outcome).toEqual({ sent: true });

    act(() => hoisted.clipCbs.forEach((cb) => cb({ session_id: "rd-1", text: "from-remote" })));
    expect(h.get().remoteClipboard).toBe("from-remote");
  });

  it("reports a send the backend dropped or failed, never as sent (#6927)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    mockedSendClipboard.mockResolvedValueOnce(false);
    let outcome: ClipboardSendOutcome | undefined;
    await act(async () => {
      outcome = await h.get().sendClipboard("dropped");
    });
    expect(outcome).toEqual({ sent: false, reason: CLIPBOARD_NOT_CONTROLLING });

    mockedSendClipboard.mockRejectedValueOnce(new Error("channel closed"));
    await act(async () => {
      outcome = await h.get().sendClipboard("failed");
    });
    expect(outcome).toEqual({ sent: false, reason: "channel closed" });
  });

  it("never sends the clipboard from a view-only session (#6927)", async () => {
    const tabId = addTab(true);
    const h = renderSession(tabId);
    await flush();

    let outcome: ClipboardSendOutcome | undefined;
    await act(async () => {
      outcome = await h.get().sendClipboard("nope");
    });
    expect(outcome).toEqual({ sent: false, reason: CLIPBOARD_VIEW_ONLY });
    expect(mockedSendClipboard).not.toHaveBeenCalled();
  });

  it("lists surfaced remote clipboard files and binds them to the host on paste (#1804)", async () => {
    const files: RemoteClipboardFile[] = [
      { name: "a.txt", relativePath: null, size: 3, isDir: false, index: 0 },
      { name: "docs", relativePath: null, size: null, isDir: true, index: 1 },
    ];
    mockedRemoteClipboardFiles.mockResolvedValue(files);
    mockedBindClipboardFiles.mockResolvedValue(1);

    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    await act(async () => {
      expect(await h.get().remoteClipboardFiles()).toEqual(files);
    });
    expect(mockedRemoteClipboardFiles).toHaveBeenCalledWith("rd-1");

    await act(async () => {
      expect(await h.get().bindClipboardFiles()).toBe(1);
    });
    expect(mockedBindClipboardFiles).toHaveBeenCalledWith("rd-1");
  });

  it("swallows a remote-clipboard-file listing error and returns none (#1804)", async () => {
    mockedRemoteClipboardFiles.mockRejectedValue(new Error("not connected"));
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    await act(async () => {
      expect(await h.get().remoteClipboardFiles()).toEqual([]);
    });
  });

  it("surfaces a cert prompt and routes the accept-for-host verdict (#1767)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    const prompt: RemoteDesktopCertPromptPayload = {
      session_id: "rd-1",
      host: "mock.local:3389",
      fingerprint: "sha256:AA:BB:CC",
      changed: false,
    };
    act(() => hoisted.certCbs.forEach((cb) => cb(prompt)));
    expect(h.get().certPrompt).toEqual(prompt);

    act(() => h.get().respondCert(true, true));
    // Dialog clears optimistically and the verdict is routed to the backend.
    expect(h.get().certPrompt).toBeNull();
    expect(mockedCertDecision).toHaveBeenCalledWith("rd-1", true, true);
  });

  it("picks up a cert prompt raised before it subscribed (#4004)", async () => {
    // The backend raises the prompt right after the connect returns — before
    // the hook listens — so the missed event is fetched once it does.
    const prompt: RemoteDesktopCertPromptPayload = {
      session_id: "rd-1",
      host: "mock.local:3389",
      fingerprint: "sha256:AA:BB:CC",
      changed: false,
    };
    mockedPendingCertPrompt.mockResolvedValue(prompt);
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    expect(mockedPendingCertPrompt).toHaveBeenCalledWith("rd-1");
    expect(h.get().certPrompt).toEqual(prompt);
    act(() => h.get().respondCert(true, false));
    expect(h.get().certPrompt).toBeNull();
    expect(mockedCertDecision).toHaveBeenCalledWith("rd-1", true, false);
  });

  it("shows no cert prompt when none is pending", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    expect(mockedPendingCertPrompt).toHaveBeenCalledWith("rd-1");
    expect(h.get().certPrompt).toBeNull();
  });

  it("ignores a cert prompt for a different session", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();

    act(() =>
      hoisted.certCbs.forEach((cb) =>
        cb({
          session_id: "other-session",
          host: "elsewhere",
          fingerprint: "sha256:ZZ",
          changed: true,
        })
      )
    );
    expect(h.get().certPrompt).toBeNull();
  });

  it("reconnects: tears down the old session and connects again", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    expect(mockedConnect).toHaveBeenCalledTimes(1);

    act(() => h.get().reconnect());
    await flush();

    expect(mockedDisconnect).toHaveBeenCalledWith("rd-1");
    expect(mockedConnect).toHaveBeenCalledTimes(2);
  });

  it("cancels an auto-reconnect: disconnects and rests on the manual prompt (#3364)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({ state: "reconnecting", reconnect_attempt: 1 });
    expect(h.get().state).toBe("reconnecting");

    act(() => h.get().cancelReconnect());
    await flush();

    expect(mockedDisconnect).toHaveBeenCalledWith("rd-1");
    expect(h.get().state).toBe("closed");
    expect(h.get().aborted).toBe(true);
    expect(h.get().reconnectAttempt).toBe(0);
    // Cancel never dials again on its own.
    expect(mockedConnect).toHaveBeenCalledTimes(1);

    // The manual Reconnect then connects fresh, without a second disconnect.
    act(() => h.get().reconnect());
    await flush();
    expect(mockedConnect).toHaveBeenCalledTimes(2);
    expect(mockedDisconnect).toHaveBeenCalledTimes(1);
  });

  it("disconnects on request: tears the session down and rests on Disconnected (#5836)", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    dispatchState({ state: "active" });

    act(() => h.get().disconnect());
    await flush();

    expect(mockedDisconnect).toHaveBeenCalledWith("rd-1");
    expect(h.get().state).toBe("closed");
    // A user disconnect is not an aborted connect: the tab says "Disconnected".
    expect(h.get().aborted).toBe(false);
    // It never dials again on its own.
    expect(mockedConnect).toHaveBeenCalledTimes(1);
  });

  // ── Cross-window tab move (#1904) ──

  it("adopts a moved-in session without opening a new connection", async () => {
    const tabId = addMovedInTab("rd-moved");
    const h = renderSession(tabId);
    await flush();

    // The destination re-attaches to the live session — never a fresh connect.
    expect(mockedConnect).not.toHaveBeenCalled();
    expect(h.get().sessionId).toBe("rd-moved");
    expect(h.get().state).toBe("active");
    // A full frame is requested so the blank canvas repaints promptly.
    expect(mockedRequestFullFrame).toHaveBeenCalledWith("rd-moved");
    // The reconnecting-view placeholder shows until the first frame.
    expect(h.get().awaitingFirstFrame).toBe(true);
    // The one-shot move marker is consumed on the adopting tab.
    const tab = useAppStore
      .getState()
      .getAllPanels()
      .flatMap((l) => l.tabs)
      .find((t) => t.id === tabId);
    expect(tab?.pendingScrollbackReplay).toBeFalsy();
  });

  it("clears the reconnecting-view placeholder once a frame paints", async () => {
    const tabId = addMovedInTab("rd-moved");
    const h = renderSession(tabId);
    await flush();
    expect(h.get().awaitingFirstFrame).toBe(true);

    act(() => h.get().noteFirstFrame());
    expect(h.get().awaitingFirstFrame).toBe(false);
  });

  it("reports a failed full-frame request of a moved-in session, not only logs it (#9289)", async () => {
    mockedRequestFullFrame.mockRejectedValueOnce("frame channel closed");
    const tabId = addMovedInTab("rd-moved");
    const h = renderSession(tabId);
    await flush();

    expect(h.get().awaitingFirstFrame).toBe(true);
    expect(h.get().fullFrameError).toBe("frame channel closed");
    // The session stays up: nothing dials or tears down.
    expect(mockedConnect).not.toHaveBeenCalled();
    expect(mockedDisconnect).not.toHaveBeenCalled();
  });

  it("requests the picture again without reconnecting (#9289)", async () => {
    mockedRequestFullFrame.mockRejectedValueOnce("frame channel closed");
    const tabId = addMovedInTab("rd-moved");
    const h = renderSession(tabId);
    await flush();
    expect(h.get().fullFrameRequests).toBe(0);

    act(() => h.get().requestFullFrameAgain());
    await flush();

    expect(mockedRequestFullFrame).toHaveBeenCalledTimes(2);
    expect(mockedRequestFullFrame).toHaveBeenLastCalledWith("rd-moved");
    expect(h.get().fullFrameError).toBeNull();
    expect(h.get().awaitingFirstFrame).toBe(true);
    expect(h.get().fullFrameRequests).toBe(1);
    expect(mockedConnect).not.toHaveBeenCalled();
    expect(mockedDisconnect).not.toHaveBeenCalled();
  });

  it("keeps the backend session alive when the source tab is moved out", async () => {
    const tabId = addTab();
    renderSession(tabId);
    await flush();
    expect(mockedConnect).toHaveBeenCalledTimes(1);

    // The move marks the session as moving before the source view unmounts.
    act(() => useAppStore.setState({ movingSessionIds: ["rd-1"] }));
    // Unmount the source view (the tab left this window's tree).
    act(() => root.render(<div />));

    // The still-running backend session must NOT be torn down, and the moving
    // flag is consumed so a later real close still cleans up.
    expect(mockedDisconnect).not.toHaveBeenCalled();
    expect(useAppStore.getState().isSessionMoving("rd-1")).toBe(false);
  });

  // ── Deterministic on-unmount teardown ──

  it("disconnects the owned session on a genuine unmount (deferred to a microtask)", async () => {
    const tabId = addTab();
    renderSession(tabId);
    await flush();
    expect(mockedConnect).toHaveBeenCalledTimes(1);
    expect(mockedDisconnect).not.toHaveBeenCalled();

    // Genuine unmount: no remount follows, so the deferred disconnect fires on
    // the next microtask tick.
    act(() => root.render(<div />));
    expect(mockedDisconnect).not.toHaveBeenCalled();
    await flush();
    expect(mockedDisconnect).toHaveBeenCalledWith("rd-1");
  });

  it("keeps the live owned session connected across a React StrictMode remount", async () => {
    // Distinct id per connect so the StrictMode-orphaned first attempt (which is
    // correctly cleaned up) is distinguishable from the live second one.
    let n = 0;
    mockedConnect.mockImplementation(() => Promise.resolve(`rd-strict-${++n}`));
    const tabId = addTab();
    let latest: RemoteDesktopSession | null = null;
    function Probe() {
      latest = useRemoteDesktopSession(tabId);
      return null;
    }
    // StrictMode double-invokes effects (mount→unmount→mount). The session the
    // tab still owns after the remount must NOT be disconnected.
    act(() =>
      root.render(
        <StrictMode>
          <Probe />
        </StrictMode>
      )
    );
    await flush();

    const owned = latest!.sessionId;
    expect(owned).toBeTruthy();
    expect(mockedDisconnect).not.toHaveBeenCalledWith(owned);
  });
});

describe("useRemoteDesktopSession — window takeover (#3388)", () => {
  /** Hand `rd-1` to another window of this app (this window is `main`). */
  function takeOverFromOtherWindow() {
    act(() => useAppStore.setState({ windowLabel: "main", sessionOwners: { "rd-1": "win-2" } }));
  }

  it("drops input, resize and clipboard while another window controls the session", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    takeOverFromOtherWindow();

    act(() => h.get().sendInput({ kind: "key", code: "KeyA", pressed: true }));
    act(() => h.get().resize(800, 600));
    await act(async () => {
      await h.get().sendClipboard("secret");
    });
    let files: RemoteClipboardFile[] = [
      { name: "x", relativePath: null, size: 1, isDir: false, index: 0 },
    ];
    let bound = -1;
    await act(async () => {
      files = await h.get().remoteClipboardFiles();
      bound = await h.get().bindClipboardFiles();
    });

    // The evicted window cannot release either: the backend releases what it
    // held on takeover (#3402).
    act(() => h.get().releaseInput());
    expect(mockedReleaseInput).not.toHaveBeenCalled();
    expect(mockedSendInput).not.toHaveBeenCalled();
    expect(mockedResize).not.toHaveBeenCalled();
    expect(mockedSendClipboard).not.toHaveBeenCalled();
    expect(mockedRemoteClipboardFiles).not.toHaveBeenCalled();
    expect(mockedBindClipboardFiles).not.toHaveBeenCalled();
    expect(files).toEqual([]);
    expect(bound).toBe(0);
  });

  it("never reclaims on its own while evicted", async () => {
    const tabId = addTab();
    renderSession(tabId);
    await flush();
    takeOverFromOtherWindow();
    await flush();
    // Still owned by the other window; nothing repainted or re-sized here.
    expect(useAppStore.getState().sessionOwners["rd-1"]).toBe("win-2");
    expect(mockedRequestFullFrame).not.toHaveBeenCalled();
    expect(mockedResize).not.toHaveBeenCalled();
  });

  it("on regaining control re-sends the latest size and requests a full frame", async () => {
    const tabId = addTab();
    const h = renderSession(tabId);
    await flush();
    act(() => h.get().resize(640, 480));
    takeOverFromOtherWindow();
    // A resize while evicted is recorded but not sent.
    act(() => h.get().resize(1024, 768, 150));
    expect(mockedResize).toHaveBeenCalledTimes(1);

    // Explicit Reclaim lands: this window owns the session again.
    act(() => useAppStore.setState({ sessionOwners: { "rd-1": "main" } }));

    expect(mockedResize).toHaveBeenLastCalledWith("rd-1", 1024, 768, 150);
    expect(mockedRequestFullFrame).toHaveBeenCalledWith("rd-1");
    act(() => h.get().sendInput({ kind: "key", code: "KeyB", pressed: true }));
    expect(mockedSendInput).toHaveBeenCalledOnce();
  });

  it("requests a full frame but no resize on regain when no size was ever requested", async () => {
    const tabId = addTab();
    renderSession(tabId);
    await flush();
    takeOverFromOtherWindow();
    act(() => useAppStore.setState({ sessionOwners: {} }));
    expect(mockedRequestFullFrame).toHaveBeenCalledWith("rd-1");
    expect(mockedResize).not.toHaveBeenCalled();
  });
});

describe("useRemoteDesktopSession — fixed resolution", () => {
  const FIXED = { resolutionMode: "fixed", width: 1920, height: 1080 };

  it("is dynamic by default and keeps Match Window", async () => {
    const tabId = addTab(false, { scaleMode: "match" });
    const h = renderSession(tabId);
    await flush();
    expect(h.get().fixedResolution).toBe(false);
    expect(h.get().scaleMode).toBe("match");
  });

  it("tells a Match Window connect the display scale (#6928)", async () => {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
    try {
      const tabId = addTab(false, { scaleMode: "match" });
      renderSession(tabId);
      await flush();
      expect(mockedConnect.mock.calls[0][1]).toMatchObject({ desktopScalePercent: 200 });
    } finally {
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    }
  });

  it("sends no display scale for a session the tab does not size (#6928)", async () => {
    const tabId = addTab(false, { ...FIXED, scaleMode: "match" });
    renderSession(tabId);
    await flush();
    expect(mockedConnect.mock.calls[0][1]).not.toHaveProperty("desktopScalePercent");
  });

  it("reports a fixed session and falls back from Match Window to Fit", async () => {
    const tabId = addTab(false, { ...FIXED, scaleMode: "match" });
    const h = renderSession(tabId);
    await flush();
    expect(h.get().fixedResolution).toBe(true);
    expect(h.get().scaleMode).toBe("fit");
  });

  it("never requests a remote resize for a fixed session", async () => {
    const tabId = addTab(false, FIXED);
    const h = renderSession(tabId);
    await flush();
    act(() => h.get().resize(640, 480));
    expect(mockedResize).not.toHaveBeenCalled();
  });

  it("reconnects with the same fixed settings and still sends no resize", async () => {
    const tabId = addTab(false, FIXED);
    const h = renderSession(tabId);
    await flush();
    act(() => h.get().resize(800, 600));

    act(() => h.get().reconnect());
    await flush();

    expect(mockedConnect).toHaveBeenCalledTimes(2);
    expect(mockedConnect).toHaveBeenLastCalledWith(
      "mock-remote-desktop",
      expect.objectContaining(FIXED),
      undefined,
      expect.any(String)
    );
    act(() => h.get().resize(1024, 768));
    expect(mockedResize).not.toHaveBeenCalled();
  });

  it("re-asserts no size when a fixed session is reclaimed from another window", async () => {
    const tabId = addTab(false, FIXED);
    const h = renderSession(tabId);
    await flush();
    act(() => useAppStore.setState({ windowLabel: "main", sessionOwners: { "rd-1": "win-2" } }));
    act(() => h.get().resize(1024, 768));
    act(() => useAppStore.setState({ sessionOwners: { "rd-1": "main" } }));
    expect(mockedRequestFullFrame).toHaveBeenCalledWith("rd-1");
    expect(mockedResize).not.toHaveBeenCalled();
  });
});

describe("useRemoteDesktopSession — multi-monitor (#3696)", () => {
  const display = (x: number, width: number) =>
    ({
      name: null,
      position: { x, y: 0 },
      size: { width, height: 1080 },
      workArea: { position: { x, y: 0 }, size: { width, height: 1080 } },
      scaleFactor: 1,
    }) as unknown as Awaited<ReturnType<typeof availableMonitors>>[number];

  it("stamps the custom layout into the connect settings and never resizes", async () => {
    vi.mocked(primaryMonitor).mockResolvedValueOnce(display(0, 1280));
    const tabId = addTab(false, { monitors: "custom", monitorCount: 2 });
    const h = renderSession(tabId);
    await flush();
    await flush();
    const settings = mockedConnect.mock.calls[0][1] as Record<string, unknown>;
    expect(settings.monitorLayout).toEqual([
      { x: 0, y: 0, width: 1280, height: 1080, primary: true, scale: 100 },
      { x: 1280, y: 0, width: 1280, height: 1080, primary: false, scale: 100 },
    ]);
    expect(h.get().multiMonitor).toBe(true);
    expect(h.get().fixedResolution).toBe(true);
    act(() => h.get().resize(640, 480));
    expect(mockedResize).not.toHaveBeenCalled();
  });

  it("re-sends the local layout on window focus when the displays changed", async () => {
    let onFocus: ((e: { payload: boolean }) => void) | null = null;
    const originalWindow = vi.mocked(getCurrentWindow).getMockImplementation();
    vi.mocked(getCurrentWindow).mockReturnValue({
      label: "main",
      onFocusChanged: vi.fn((cb: (e: { payload: boolean }) => void) => {
        onFocus = cb;
        return Promise.resolve(() => {});
      }),
    } as unknown as ReturnType<typeof getCurrentWindow>);
    const one = display(0, 1920);
    vi.mocked(primaryMonitor).mockResolvedValue(one);
    vi.mocked(availableMonitors).mockResolvedValue([one, display(1920, 1920)]);
    const tabId = addTab(false, { monitors: "all" });
    renderSession(tabId);
    await flush();
    await flush();
    await flush();
    expect(onFocus).not.toBeNull();

    // Same displays: nothing is re-sent.
    await act(async () => onFocus?.({ payload: true }));
    await flush();
    expect(vi.mocked(remoteDesktopSetMonitorLayout)).not.toHaveBeenCalled();

    // A third display was plugged in.
    vi.mocked(availableMonitors).mockResolvedValue([one, display(1920, 1920), display(3840, 1280)]);
    await act(async () => onFocus?.({ payload: true }));
    await flush();
    const sent = vi.mocked(remoteDesktopSetMonitorLayout).mock.calls[0];
    expect(sent[0]).toBe("rd-1");
    expect(sent[1]).toHaveLength(3);
    vi.mocked(availableMonitors).mockResolvedValue([]);
    vi.mocked(primaryMonitor).mockResolvedValue(null);
    if (originalWindow) vi.mocked(getCurrentWindow).mockImplementation(originalWindow);
  });
});

describe("useRemoteDesktopSession — shared event listeners (#4378)", () => {
  /** Render one hook per tab in the same root. */
  function renderSessions(tabIds: string[]): Array<() => RemoteDesktopSession> {
    const latest: Array<RemoteDesktopSession | null> = tabIds.map(() => null);
    function Probe({ tabId, index }: { tabId: string; index: number }) {
      latest[index] = useRemoteDesktopSession(tabId);
      return null;
    }
    act(() =>
      root.render(
        <>
          {tabIds.map((id, i) => (
            <Probe key={id} tabId={id} index={i} />
          ))}
        </>
      )
    );
    return tabIds.map((_, i) => () => {
      const s = latest[i];
      if (!s) throw new Error("hook not rendered");
      return s;
    });
  }

  it("two sessions share one listener per event type and get only their own events", async () => {
    mockedConnect.mockResolvedValueOnce("rd-1").mockResolvedValueOnce("rd-2");
    const [a, b] = renderSessions([addTab(), addTab()]);
    await flush();
    expect(a().sessionId).toBe("rd-1");
    expect(b().sessionId).toBe("rd-2");

    // One global Tauri listener per event type, not one per tab.
    expect(hoisted.stateCbs).toHaveLength(1);
    expect(hoisted.clipCbs).toHaveLength(1);
    expect(hoisted.certCbs).toHaveLength(1);

    act(() => hoisted.clipCbs.forEach((cb) => cb({ session_id: "rd-2", text: "for-b" })));
    expect(a().remoteClipboard).toBeNull();
    expect(b().remoteClipboard).toBe("for-b");

    const prompt: RemoteDesktopCertPromptPayload = {
      session_id: "rd-1",
      host: "a.local:3389",
      fingerprint: "sha256:AA",
      changed: false,
    };
    act(() => hoisted.certCbs.forEach((cb) => cb(prompt)));
    expect(a().certPrompt).toEqual(prompt);
    expect(b().certPrompt).toBeNull();

    dispatchState({ session_id: "rd-2", state: "reconnecting", reconnect_attempt: 1 });
    expect(b().state).toBe("reconnecting");
    expect(a().state).not.toBe("reconnecting");
  });

  it("unsubscribes its session callbacks on unmount", async () => {
    const h = renderSessions([addTab()]);
    await flush();
    expect(h[0]().sessionId).toBe("rd-1");
    expect(remoteDesktopDispatcher.subscriberCount()).toBeGreaterThan(0);

    act(() => root.render(<></>));
    await flush();
    expect(remoteDesktopDispatcher.subscriberCount()).toBe(0);
  });
});

describe("useRemoteDesktopSession — typed password saved only once connected (#5197)", () => {
  /** Hold a write for `tabId` and return the spy plus the outcome promise. */
  function hold(tabId: string) {
    const persist = vi.fn(() => Promise.resolve());
    const outcome = holdGraphicalSecretUntilConnected(tabId, persist);
    return { persist, outcome };
  }

  it("writes the held password once the connect resolves", async () => {
    let resolveConnect: (id: string) => void = () => {};
    mockedConnect.mockImplementationOnce(
      () => new Promise<string>((res) => (resolveConnect = res))
    );
    const tabId = addTab();
    const { persist, outcome } = hold(tabId);
    renderSession(tabId);
    await flush();
    expect(persist).not.toHaveBeenCalled();

    resolveConnect("rd-1");
    await flush();
    expect(persist).toHaveBeenCalledTimes(1);
    await expect(outcome).resolves.toBe("persisted");
  });

  it("writes it only once the helper signed in, not when it started (#6062)", async () => {
    let resolveConnect: (id: string) => void = () => {};
    mockedConnect.mockImplementationOnce(
      () => new Promise<string>((res) => (resolveConnect = res))
    );
    const tabId = addTab();
    const { persist, outcome } = hold(tabId);
    renderSession(tabId);
    await flush();
    dispatchState({ state: "connecting" });
    resolveConnect("rd-1");
    await flush();
    expect(persist).not.toHaveBeenCalled();
    act(() => dispatchState({ state: "active" }));
    await flush();
    expect(persist).toHaveBeenCalledTimes(1);
    await expect(outcome).resolves.toBe("persisted");
  });

  it("drops it when the helper's logon is rejected after the connect returned (#6062)", async () => {
    let resolveConnect: (id: string) => void = () => {};
    mockedConnect.mockImplementationOnce(
      () => new Promise<string>((res) => (resolveConnect = res))
    );
    const tabId = addTab();
    const { persist, outcome } = hold(tabId);
    renderSession(tabId);
    await flush();
    dispatchState({ state: "authenticating" });
    resolveConnect("rd-1");
    await flush();
    act(() => dispatchState({ state: "authFailed" }));
    await flush();
    expect(persist).not.toHaveBeenCalled();
    await expect(outcome).resolves.toBe("discarded");
  });

  it("drops it when the server rejects the password", async () => {
    mockedConnect.mockRejectedValueOnce("[thub-code:auth_failed] Authentication failed");
    const tabId = addTab();
    const { persist, outcome } = hold(tabId);
    const h = renderSession(tabId);
    await flush();
    expect(h.get().state).toBe("authFailed");
    await expect(outcome).resolves.toBe("discarded");

    // A manual Reconnect that then succeeds writes nothing: the typo is gone.
    act(() => h.get().reconnect());
    await flush();
    expect(h.get().state).toBe("active");
    expect(persist).not.toHaveBeenCalled();
  });

  it("drops it when the connect fails or is canceled", async () => {
    mockedConnect.mockRejectedValueOnce("Connection failed: refused");
    const failedTab = addTab();
    const failed = hold(failedTab);
    renderSession(failedTab);
    await flush();
    await expect(failed.outcome).resolves.toBe("discarded");

    act(() => root.render(<></>));
    await flush();
    mockedConnect.mockImplementationOnce(() => new Promise<string>(() => {}));
    const canceledTab = addTab();
    const canceled = hold(canceledTab);
    const h = renderSession(canceledTab);
    await flush();
    act(() => h.get().cancelConnect());
    await expect(canceled.outcome).resolves.toBe("discarded");
    expect(failed.persist).not.toHaveBeenCalled();
    expect(canceled.persist).not.toHaveBeenCalled();
  });

  it("drops it when the tab closes before connecting", async () => {
    mockedConnect.mockImplementationOnce(() => new Promise<string>(() => {}));
    const tabId = addTab();
    const { persist, outcome } = hold(tabId);
    renderSession(tabId);
    await flush();
    const panel = useAppStore
      .getState()
      .getAllPanels()
      .find((l) => l.tabs.some((t) => t.id === tabId));
    if (!panel) throw new Error("tab has no panel");
    act(() => useAppStore.getState().closeTab(tabId, panel.id));
    act(() => root.render(<></>));
    await flush();
    await expect(outcome).resolves.toBe("discarded");
    expect(hasHeldGraphicalSecret(tabId)).toBe(false);
    expect(persist).not.toHaveBeenCalled();
  });

  it("keeps it across a React StrictMode remount, then writes it on connect", async () => {
    const tabId = addTab();
    const { persist, outcome } = hold(tabId);
    function Probe() {
      useRemoteDesktopSession(tabId);
      return null;
    }
    act(() =>
      root.render(
        <StrictMode>
          <Probe />
        </StrictMode>
      )
    );
    await flush();
    await expect(outcome).resolves.toBe("persisted");
    expect(persist).toHaveBeenCalledTimes(1);
  });
});
