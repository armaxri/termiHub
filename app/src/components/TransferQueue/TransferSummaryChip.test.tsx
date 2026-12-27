import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { TransferEntry } from "@/types/transfer";

const view = vi.hoisted(() => ({ queue: {} as Record<string, unknown> }));

vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => view,
}));

import { TransferSummaryChip } from "./TransferSummaryChip";
import {
  isTransferSummaryHosted,
  isTransferSummaryShown,
  resetTransferSummaries,
} from "./transferSummaryVisibility";
import { TooltipProvider } from "@/components/ui";

let container: HTMLDivElement;
let root: Root;

function entry(id: string, sessionId: string, state: TransferEntry["state"]): TransferEntry {
  return { id, sessionId, state } as TransferEntry;
}

function render(sessionId: string | null) {
  act(() =>
    root.render(
      <TooltipProvider>
        <TransferSummaryChip sessionId={sessionId} />
      </TooltipProvider>
    )
  );
}

beforeEach(() => {
  resetTransferSummaries();
  view.queue = {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("TransferSummaryChip — the one transfer report on screen (#5859)", () => {
  it("marks its session's summary shown while it renders, and releases it on unmount", () => {
    view.queue = { t1: entry("t1", "sess-a", "completed") };
    render("sess-a");
    expect(container.textContent).toContain("1 done");
    expect(isTransferSummaryShown("sess-a")).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    expect(isTransferSummaryShown("sess-a")).toBe(false);
  });

  it("marks nothing shown when the session has no transfers to summarise", () => {
    view.queue = { t1: entry("t1", "sess-b", "completed") };
    render("sess-a");
    expect(container.textContent).toBe("");
    expect(isTransferSummaryShown("sess-a")).toBe(false);
  });

  it("hosts its session's report before the region has a row, until unmount (#7425)", () => {
    render("sess-a");
    expect(container.textContent).toBe("");
    expect(isTransferSummaryHosted("sess-a")).toBe(true);
    expect(isTransferSummaryHosted("sess-b")).toBe(false);

    render("sess-b");
    expect(isTransferSummaryHosted("sess-a")).toBe(false);
    expect(isTransferSummaryHosted("sess-b")).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    expect(isTransferSummaryHosted("sess-b")).toBe(false);
  });

  it("marks nothing without a session", () => {
    render(null);
    expect(isTransferSummaryShown("sess-a")).toBe(false);
    expect(isTransferSummaryHosted("sess-a")).toBe(false);
  });
});

describe("TransferSummaryChip — failed transfers always show (#8310)", () => {
  const failedPart = () => container.querySelector('[data-testid="transfer-summary-failed"]');

  it("names failed transfers beside the running count, with the failure glyph", () => {
    view.queue = {
      a: entry("a", "sess-a", "active"),
      b: entry("b", "sess-a", "queued"),
      f: entry("f", "sess-a", "failed"),
    };
    render("sess-a");
    expect(container.textContent).toContain("1 transferring · 1 queued · 1 failed");
    expect(failedPart()?.querySelector("svg.ui-meaning-tone--failure")).not.toBeNull();
  });

  it("says what failed once nothing runs, in the failed tone", () => {
    view.queue = {
      d: entry("d", "sess-a", "completed"),
      f1: entry("f1", "sess-a", "failed"),
      f2: entry("f2", "sess-a", "failed"),
    };
    render("sess-a");
    expect(container.textContent).toContain("1 done · 2 failed");
    expect(failedPart()?.querySelector("svg.ui-meaning-tone--failure")).not.toBeNull();
    const chip = container.querySelector('[data-testid="file-browser-transfer-summary"]');
    expect(chip?.className).toContain("transfer-summary-chip--failed");
  });

  it("draws no failure glyph when nothing failed", () => {
    view.queue = { a: entry("a", "sess-a", "active") };
    render("sess-a");
    expect(container.textContent).toContain("1 transferring");
    expect(failedPart()).toBeNull();
  });
});

describe("TransferSummaryChip — paused and waiting transfers are not running (#9405)", () => {
  const chip = () => container.querySelector('[data-testid="file-browser-transfer-summary"]');

  it("names a link-waiting transfer apart from the running one, in amber", () => {
    view.queue = {
      a: entry("a", "sess-a", "active"),
      w: {
        ...entry("w", "sess-a", "paused"),
        error: "Connection lost",
        errorCode: "connection_lost",
      },
    };
    render("sess-a");
    expect(chip()?.textContent).toBe("1 transferring · 1 waiting for reconnect");
    expect(chip()?.className).toContain("transfer-summary-chip--warning");
    const waiting = container.querySelector('[data-testid="transfer-summary-warning"]');
    expect(waiting?.querySelector("svg.ui-meaning-tone--warning")).not.toBeNull();
  });

  it("says 'paused' for the user's own pause, without the amber tone", () => {
    view.queue = { a: entry("a", "sess-a", "paused"), b: entry("b", "sess-a", "paused") };
    render("sess-a");
    expect(chip()?.textContent).toBe("2 paused");
    expect(chip()?.className).not.toContain("transfer-summary-chip--warning");
  });
});
