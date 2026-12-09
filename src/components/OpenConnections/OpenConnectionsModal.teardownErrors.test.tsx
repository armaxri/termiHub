/**
 * Regression tests for surfacing swallowed teardown failures in the Open
 * Connections panel (UX-033 / FEC-009 / WA-FE-005). Previously the kill /
 * disconnect / stop actions did `.catch(() => {})` while optimistically removing
 * the row, so a failed teardown left the user believing a still-live connection
 * was gone with no toast and no log.
 *
 * Each test drives a rejecting backend call and asserts that the failure now
 * (a) lands in the LogViewer via `frontendError`, (b) surfaces a `toast.error`,
 * and (c) does NOT drop the row (the resource is still live).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureLine } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { LocalSessionInfo } from "@/services/api";

const toastError = vi.fn();
// Every toast.failure the modal raised, so a test can press its Retry (#6903).
const toastFailures: ToastFailure[] = [];
const frontendErrorMock = vi.fn();

const closeTerminal = vi.fn<(id: string, intentional?: boolean) => Promise<void>>();
const xServerStop = vi.fn<() => Promise<void>>();
const listLocalSessions = vi.fn<() => Promise<LocalSessionInfo[]>>();

vi.mock("@/services/api", () => ({
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  focusWindow: vi.fn(() => Promise.resolve()),
  listLocalSessions: () => listLocalSessions(),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  closeTerminal: (id: string, intentional?: boolean) => closeTerminal(id, intentional),
  closeAgentSession: vi.fn(() => Promise.resolve()),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
  cancelConnectAgent: vi.fn(() => Promise.resolve(true)),
  pruneDeadAgents: vi.fn(() => Promise.resolve([])),
  xServerStatus: vi.fn(() =>
    Promise.resolve({
      state: "running",
      platform: "windows",
      managed: true,
      displayNumber: 0,
      sessionCount: 0,
    })
  ),
  xServerStop: () => xServerStop(),
}));

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStopAll: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      error: (m: string) => toastError(m),
      failure: (f: ToastFailure) => {
        toastFailures.push(f);
        return toastError(failureLine(f));
      },
      success: vi.fn(),
    },
  };
});

vi.mock("@/utils/frontendLog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/frontendLog")>();
  return {
    ...actual,
    frontendError: (target: string, message: string) => frontendErrorMock(target, message),
  };
});

import { OpenConnectionsModal } from "./OpenConnectionsModal";

function localSession(id: string, title: string): LocalSessionInfo {
  return { id, title, connectionType: "local", alive: true, spawned: false };
}

function rowsMatching(text: string): Element[] {
  return Array.from(document.querySelectorAll(".oc-row")).filter((r) =>
    r.querySelector(".oc-row__title")?.textContent?.includes(text)
  );
}

describe("OpenConnectionsModal — swallowed teardown failures are surfaced", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    toastError.mockClear();
    toastFailures.length = 0;
    frontendErrorMock.mockClear();
    closeTerminal.mockReset();
    xServerStop.mockReset();
    listLocalSessions.mockReset();
    listLocalSessions.mockResolvedValue([]);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderModal() {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <OpenConnectionsModal open={true} onOpenChange={() => {}} />
        </TooltipProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function flush() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("keeps the row, logs, and toasts when a single local-session kill fails", async () => {
    listLocalSessions.mockResolvedValue([localSession("sess-1", "My Shell")]);
    closeTerminal.mockRejectedValue(new Error("backend down"));
    await renderModal();

    const row = rowsMatching("My Shell")[0];
    const killBtn = row?.querySelector(".oc-row__kill") as HTMLButtonElement;
    expect(killBtn).not.toBeNull();
    await act(async () => {
      killBtn.click();
      await Promise.resolve();
    });
    await flush();

    // The kill still routed the intentional-kill flag to the backend...
    expect(closeTerminal).toHaveBeenCalledWith("sess-1", true);
    // ...but since it rejected, the row is NOT dropped (the session is still live).
    expect(rowsMatching("My Shell")).toHaveLength(1);
    // ...and the intentional-kill marker is cleared (FES2-003, #4388): the session
    // is still live, so a later genuine drop must not be misread as a user kill.
    expect(useAppStore.getState().intentionallyKilledSessions["sess-1"]).toBeUndefined();
    // And the failure is surfaced both ways.
    expect(frontendErrorMock).toHaveBeenCalledWith(
      "open_connections",
      expect.stringContaining("sess-1")
    );
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("drops only the sessions whose bulk kill succeeded and keeps the failed one", async () => {
    listLocalSessions.mockResolvedValue([
      localSession("sess-ok", "Good Shell"),
      localSession("sess-bad", "Bad Shell"),
    ]);
    closeTerminal.mockImplementation((id: string) =>
      id === "sess-bad" ? Promise.reject(new Error("stuck")) : Promise.resolve()
    );
    await renderModal();

    // "Stop all" for the Local sessions section, then confirm the dialog.
    const killAll = Array.from(document.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "Stop all Local sessions"
    ) as HTMLButtonElement;
    expect(killAll).not.toBeNull();
    await act(async () => killAll.click());
    const confirm = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]'
    ) as HTMLButtonElement;
    expect(confirm).not.toBeNull();
    await act(async () => {
      confirm.click();
      await Promise.resolve();
    });
    await flush();

    // The succeeded session is gone; the failed one is still listed + killable.
    expect(rowsMatching("Good Shell")).toHaveLength(0);
    expect(rowsMatching("Bad Shell")).toHaveLength(1);
    // The failed kill's marker is cleared (FES2-003, #4388); the succeeded one
    // stays armed for the exit handler to consume.
    expect(useAppStore.getState().intentionallyKilledSessions["sess-bad"]).toBeUndefined();
    expect(useAppStore.getState().intentionallyKilledSessions["sess-ok"]).toBe(true);
    expect(frontendErrorMock).toHaveBeenCalledWith(
      "open_connections",
      expect.stringContaining("sess-bad")
    );
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("keeps the X server row, logs, and toasts when the stop fails", async () => {
    xServerStop.mockRejectedValue(new Error("cannot stop"));
    await renderModal();

    const stopBtn = document.querySelector(
      '[data-testid="open-connections-x-server-stop"]'
    ) as HTMLButtonElement;
    expect(stopBtn).not.toBeNull();
    await act(async () => {
      stopBtn.click();
      await Promise.resolve();
    });
    await flush();

    expect(xServerStop).toHaveBeenCalledTimes(1);
    // The X server row is NOT removed — it is still running.
    expect(document.querySelector('[data-testid="open-connections-x-server-row"]')).not.toBeNull();
    expect(frontendErrorMock).toHaveBeenCalledWith(
      "open_connections",
      expect.stringContaining("X server")
    );
    expect(toastError).toHaveBeenCalledTimes(1);
  });
  /** Press the Retry of the last failure toast and let the retried call settle. */
  async function pressRetry() {
    const retry = toastFailures[toastFailures.length - 1]?.retry;
    expect(retry).toBeTypeOf("function");
    await act(async () => {
      retry?.();
      await Promise.resolve();
    });
    await flush();
  }

  describe("Retry on the failure toast tries the same stop again (#6903)", () => {
    it("retries a failed local-session stop and drops the row once it succeeds", async () => {
      listLocalSessions.mockResolvedValue([localSession("sess-1", "My Shell")]);
      closeTerminal.mockRejectedValueOnce(new Error("backend down"));
      closeTerminal.mockResolvedValue(undefined);
      await renderModal();

      const row = rowsMatching("My Shell")[0];
      const killBtn = row?.querySelector(".oc-row__kill") as HTMLButtonElement;
      await act(async () => {
        killBtn.click();
        await Promise.resolve();
      });
      await flush();
      expect(rowsMatching("My Shell")).toHaveLength(1);

      await pressRetry();

      expect(closeTerminal).toHaveBeenCalledTimes(2);
      expect(closeTerminal).toHaveBeenLastCalledWith("sess-1", true);
      expect(rowsMatching("My Shell")).toHaveLength(0);
    });

    it("retries only the sessions whose bulk stop failed", async () => {
      listLocalSessions.mockResolvedValue([
        localSession("sess-ok", "Good Shell"),
        localSession("sess-bad", "Bad Shell"),
      ]);
      let badAttempts = 0;
      closeTerminal.mockImplementation((id: string) => {
        if (id !== "sess-bad") return Promise.resolve();
        badAttempts += 1;
        return badAttempts === 1 ? Promise.reject(new Error("stuck")) : Promise.resolve();
      });
      await renderModal();

      const killAll = Array.from(document.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === "Stop all Local sessions"
      ) as HTMLButtonElement;
      await act(async () => killAll.click());
      const confirm = document.querySelector(
        '[data-testid="confirm-dialog-confirm"]'
      ) as HTMLButtonElement;
      await act(async () => {
        confirm.click();
        await Promise.resolve();
      });
      await flush();
      expect(rowsMatching("Bad Shell")).toHaveLength(1);
      closeTerminal.mockClear();

      await pressRetry();

      // Only the failed session is stopped again; the one already gone is not.
      expect(closeTerminal).toHaveBeenCalledTimes(1);
      expect(closeTerminal).toHaveBeenCalledWith("sess-bad", true);
      expect(rowsMatching("Bad Shell")).toHaveLength(0);
    });

    it("retries a failed X server stop", async () => {
      xServerStop.mockRejectedValueOnce(new Error("cannot stop"));
      xServerStop.mockResolvedValue(undefined);
      await renderModal();

      const stopBtn = document.querySelector(
        '[data-testid="open-connections-x-server-stop"]'
      ) as HTMLButtonElement;
      await act(async () => {
        stopBtn.click();
        await Promise.resolve();
      });
      await flush();
      expect(xServerStop).toHaveBeenCalledTimes(1);

      await pressRetry();

      expect(xServerStop).toHaveBeenCalledTimes(2);
      // The retried stop succeeded, so no second failure toast.
      expect(toastError).toHaveBeenCalledTimes(1);
    });
  });
});
