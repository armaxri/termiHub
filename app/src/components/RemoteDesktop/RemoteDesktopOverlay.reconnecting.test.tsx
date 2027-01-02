/**
 * The remote-desktop reconnecting overlay carries the terminal reconnect
 * strip's content and actions (#9388): a countdown to the next attempt (never
 * "0s elapsed" during the backoff), the last attempt's humanised reason with
 * Details, and Retry now, Stop reconnecting and Edit connection, in the
 * strip's order.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { RemoteDesktopOverlay } from "./RemoteDesktopOverlay";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";
import { LAST_ATTEMPT_PREFIX } from "@/utils/reconnectStatus";

const NOW = 1_700_000_000_000;
const REFUSED = "RDP TCP connect to rd-host:3389 failed: Connection refused (os error 61)";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function buttonLabels(): string[] {
  const row = container.querySelector(".ui-content-overlay__actions");
  return Array.from(row?.querySelectorAll("button") ?? []).map((b) => b.textContent ?? "");
}

function render(
  overrides: Partial<{
    nextAttemptAt: number | null;
    message: string | null;
    errorKind: ConnectionErrorKind;
    editable: boolean;
    retryNow: boolean;
  }> = {}
) {
  const onCancel = vi.fn();
  const onRetryNow = vi.fn();
  const onEditConnection = vi.fn();
  act(() => {
    root.render(
      <RemoteDesktopOverlay
        state="reconnecting"
        host="rd-host"
        reconnectAttempt={3}
        nextAttemptAt={
          overrides.nextAttemptAt === undefined ? NOW + 30_000 : overrides.nextAttemptAt
        }
        message={overrides.message === undefined ? REFUSED : overrides.message}
        errorKind={overrides.errorKind ?? "refused"}
        onCancel={onCancel}
        onRetryNow={overrides.retryNow === false ? undefined : onRetryNow}
        onCancelConnect={vi.fn()}
        onReconnect={vi.fn()}
        onCloseTab={vi.fn()}
        onEditConnection={overrides.editable === false ? undefined : onEditConnection}
        isActive
      />
    );
  });
  return { onCancel, onRetryNow, onEditConnection };
}

describe("RemoteDesktopOverlay reconnecting (#9388)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("counts down to the next attempt instead of showing the elapsed time", () => {
    render();
    const time = query("remote-desktop-reconnect-countdown");
    expect(time?.textContent).toBe("Attempt 3 of 10 · next try in 30s");
    expect(time?.textContent).not.toContain("elapsed");
    act(() => vi.advanceTimersByTime(12_000));
    expect(time?.textContent).toBe("Attempt 3 of 10 · next try in 18s");
  });

  it("shows the running attempt once the wait is over, and drops Retry now", () => {
    render({ nextAttemptAt: NOW + 2_000 });
    expect(query("remote-desktop-retry-now")).not.toBeNull();
    act(() => vi.advanceTimersByTime(2_500));
    expect(query("remote-desktop-reconnect-countdown")?.textContent).toMatch(
      /^Attempt 3 of 10 · \ds elapsed$/
    );
    expect(query("remote-desktop-retry-now")).toBeNull();
  });

  it("says why the last attempt failed, humanised, with the raw text behind Details", () => {
    render();
    const reason = query("remote-desktop-reconnect-last-attempt-reason");
    const line = reason?.querySelector(".terminal-failure-cause__line");
    expect(line?.textContent).toMatch(new RegExp(`^${LAST_ATTEMPT_PREFIX} `));
    // The hint leads; the OS text is the Details.
    expect(line?.textContent).not.toContain("os error 61");
    const details = reason?.querySelector("[data-testid=terminal-connection-error-details]");
    expect(details?.textContent).toContain("os error 61");
    // The reason is announced with the attempt.
    const live = query("content-overlay-live");
    expect(live?.textContent ?? "").toContain(
      `Reconnecting to rd-host… Attempt 3 of 10. ${LAST_ATTEMPT_PREFIX}`
    );
  });

  it("names the host in the headline and the announcement (#9771)", () => {
    render({ message: null });
    expect(container.querySelector(".ui-content-overlay__heading")?.textContent).toBe(
      "Reconnecting to rd-host…"
    );
    expect(query("content-overlay-live")?.textContent).toBe(
      "Reconnecting to rd-host… Attempt 3 of 10"
    );
  });

  it("offers Retry now, Stop reconnecting and Edit connection in the strip's order", () => {
    const { onCancel, onRetryNow, onEditConnection } = render();
    const labels = buttonLabels();
    expect(labels[0]).toBe("Retry now");
    expect(labels[1]).toBe("Stop reconnecting");
    expect(labels[labels.length - 1]).toBe("Edit connection");
    // Retry now resolves the wait: the primary action.
    const retryNow = query("remote-desktop-retry-now");
    expect(retryNow?.className).toContain("primary");

    act(() => retryNow?.click());
    expect(onRetryNow).toHaveBeenCalledOnce();
    act(() => query("remote-desktop-stop-reconnecting")?.click());
    expect(onCancel).toHaveBeenCalledOnce();
    act(() => query("remote-desktop-reconnect-edit")?.click());
    expect(onEditConnection).toHaveBeenCalledOnce();
  });

  it("centres the last attempt's cause in the overlay's column (#10075)", () => {
    render();
    const reason = query("remote-desktop-reconnect-last-attempt-reason");
    expect(reason?.classList.contains("terminal-failure-cause--centered")).toBe(true);
  });

  it("before any attempt failed: no reason and no Edit connection", () => {
    render({ message: null });
    expect(query("remote-desktop-reconnect-last-attempt-reason")).toBeNull();
    expect(query("remote-desktop-reconnect-edit")).toBeNull();
    expect(buttonLabels()).toEqual(["Retry now", "Stop reconnecting"]);
  });

  it("no Edit connection for a tab not opened from a saved connection", () => {
    render({ editable: false });
    expect(query("remote-desktop-reconnect-edit")).toBeNull();
  });

  it("without a known next attempt: no countdown and no Retry now", () => {
    render({ nextAttemptAt: null });
    expect(query("remote-desktop-retry-now")).toBeNull();
    expect(query("remote-desktop-reconnect-countdown")?.textContent).toMatch(
      /^Attempt 3 of 10 · \ds elapsed$/
    );
  });
});
