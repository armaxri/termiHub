import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TransferEntryRow } from "./TransferEntry";
import { STALL_NOTICE_SECONDS, transferStallSeconds } from "./transferStall";
import { TooltipProvider } from "@/components/ui";
import type { TransferEntry } from "@/types/transfer";

/** The engine's `STALL_TIMEOUT` (crates/core/src/files/transfer/attempt.rs). */
const ENGINE_STALL_TIMEOUT_SECONDS = 60;

const T0 = 1_800_000_000_000;

function entry(overrides: Partial<TransferEntry> = {}): TransferEntry {
  return {
    id: "t1",
    sessionId: "sess-a",
    direction: "download",
    name: "report.pdf",
    path: "/pub/report.pdf",
    state: "active",
    transferred: 78,
    totalBytes: 100,
    percent: 78,
    speedBytesPerSec: 23 * 1024,
    etaSeconds: null,
    updatedAt: T0,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function render(e: TransferEntry, compact = false) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TransferEntryRow
          entry={e}
          compact={compact}
          onPause={vi.fn()}
          onResume={vi.fn()}
          onCancel={vi.fn()}
          onRetry={vi.fn()}
          onRemove={vi.fn()}
        />
      </TooltipProvider>
    );
  });
}

function status(): HTMLElement | null {
  return container.querySelector('[data-testid="transfer-row-status"]');
}

function barIsAmber(): boolean {
  return container
    .querySelector('[role="progressbar"]')!
    .classList.contains("ui-progress--warning");
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

// #9176: an active row that moved no bytes for ~10 s says so, amber, instead
// of a silently frozen bar until the engine's 60 s stall abort.
describe("TransferEntryRow stall notice", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("stays quiet while data arrived within the last 10 s", () => {
    render(entry());
    advance(9_000);
    expect(status()?.textContent).toBe("");
    expect(barIsAmber()).toBe(false);
  });

  it("says no data arrived after 10 s without bytes, in amber", () => {
    render(entry());
    advance(10_000);
    expect(status()?.textContent).toBe("No data for 10s…");
    expect(status()?.classList.contains("transfer-row__status--stalled")).toBe(true);
    expect(barIsAmber()).toBe(true);
    advance(2_000);
    expect(status()?.textContent).toBe("No data for 12s…");
  });

  it("says so in the compact row too", () => {
    render(entry(), true);
    advance(12_000);
    expect(status()?.textContent).toBe("No data for 12s…");
    expect(barIsAmber()).toBe(true);
  });

  it("clears the notice as soon as bytes move again", () => {
    render(entry());
    advance(15_000);
    expect(status()?.textContent).toBe("No data for 15s…");
    render(entry({ transferred: 90, percent: 90, updatedAt: T0 + 15_000 }));
    expect(status()?.textContent).toBe("");
    expect(barIsAmber()).toBe(false);
  });

  it("lets a retrying row say it is retrying, not stalled", () => {
    render(entry({ error: "Connection reset by peer", errorCode: "connection_lost" }));
    advance(20_000);
    expect(status()?.textContent).toBe("Connection lost, retrying…");
  });

  it("never marks a paused or queued row as stalled", () => {
    render(entry({ state: "paused" }));
    advance(20_000);
    expect(status()?.textContent).toBe("paused");
    render(entry({ state: "queued" }));
    advance(20_000);
    expect(status()?.textContent).toBe("queued");
  });

  it("counts a row shown with an old timestamp from when it was shown", () => {
    // A restored row, or one shown long after its last event, does not open
    // on a stale "No data for 3h".
    vi.setSystemTime(T0 + 3 * 3600_000);
    render(entry());
    expect(status()?.textContent).toBe("");
    advance(10_000);
    expect(status()?.textContent).toBe("No data for 10s…");
  });
});

describe("transferStallSeconds", () => {
  it("is null under the notice threshold and the seconds from it on", () => {
    expect(transferStallSeconds(entry(), T0 + 9_999)).toBeNull();
    expect(transferStallSeconds(entry(), T0 + 10_000)).toBe(10);
  });

  it("warns well before the engine's 60 s stall abort retries the attempt", () => {
    // The notice is a heads-up, not the abort: the engine still waits its own
    // STALL_TIMEOUT before it gives up on the attempt.
    expect(STALL_NOTICE_SECONDS).toBe(10);
    expect(STALL_NOTICE_SECONDS).toBeLessThan(ENGINE_STALL_TIMEOUT_SECONDS);
    expect(transferStallSeconds(entry(), T0 + ENGINE_STALL_TIMEOUT_SECONDS * 1000 - 1_000)).toBe(
      59
    );
  });
});
