/**
 * Render-count regression for #6587: a progress sample for one transfer must
 * re-render only that transfer's row, not every row in the list. The projection
 * client keeps every unchanged entry's identity, so the memoised
 * `TransferEntryRow` skips them; this pins that the memo, and the stable
 * handlers the parents pass, stay in place.
 *
 * A row's render is counted through the `Progress` bar it renders every time:
 * the mock records the bar's accessible label, which names the row's transfer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const renders = vi.hoisted(() => ({ byName: new Map<string, number>() }));

vi.mock("@/services/api", () => ({
  transferPause: vi.fn(() => Promise.resolve(true)),
  transferResume: vi.fn(() => Promise.resolve(true)),
  transferCancel: vi.fn(() => Promise.resolve(true)),
  transferRetry: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  const ActualProgress = actual.Progress;
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
    Progress: (props: Parameters<typeof ActualProgress>[0]) => {
      // The label is "<name> — <percent or direction>"; the name identifies the row.
      const name = String(props.label ?? "").split(" — ")[0];
      renders.byName.set(name, (renders.byName.get(name) ?? 0) + 1);
      return <ActualProgress {...props} />;
    },
  };
});

import { TransferQueue } from "./TransferQueue";
import { TransferEntryRow } from "./TransferEntry";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedTransfers } from "@/store/useProjectedTransfers";
import { useTransferControls } from "@/hooks/useTransferControls";
import {
  __emitTransfersViewForTest,
  currentTransfersView,
  ensureTransfersSubscribed,
} from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";

const ROWS = 300;

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;

/** `ROWS` transfers across two sessions; row `i` is named `row-i.bin`. */
function manyEntries(): TransferEntry[] {
  return Array.from({ length: ROWS }, (_, i) =>
    fakeTransferEntry(`t${i}`, {
      name: `row-${i}.bin`,
      sessionId: i % 2 === 0 ? "sess-a" : "sess-b",
      // A mix of states, so every control set is on screen.
      state: i % 5 === 0 ? "queued" : i % 7 === 0 ? "failed" : "active",
      error: i % 7 === 0 ? "Permission denied" : undefined,
      percent: 10,
      transferred: 100,
    })
  );
}

/**
 * Commit the next view the way a real progress diff does: the projection client
 * applies it copy-on-write, so only the changed entry gets a new identity.
 */
let version = 1_000_000;

function emitProgress(id: string, percent: number) {
  const view = currentTransfersView();
  const prev = view.queue[id];
  const next = {
    ...view,
    queue: { ...view.queue, [id]: { ...prev, percent, transferred: percent * 10 } },
  };
  version += 1;
  act(() => __emitTransfersViewForTest(next, version));
}

function rendersOf(name: string): number {
  return renders.byName.get(name) ?? 0;
}

function totalRenders(): number {
  let total = 0;
  for (const n of renders.byName.values()) total += n;
  return total;
}

describe("transfer rows re-render only when their entry changes (#6587)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    ({ transport, teardown } = installTransferHarness());
    await ensureTransfersSubscribed();
    transport.seed(transfersView(manyEntries()));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardown();
    renders.byName.clear();
  });

  it("a progress sample in the Transfer Queue re-renders exactly one of 300 rows", async () => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <TransferQueue />
        </TooltipProvider>
      );
    });
    expect(container.querySelectorAll('[data-testid="transfer-row"]')).toHaveLength(ROWS);
    expect(rendersOf("row-1.bin")).toBeGreaterThan(0);

    renders.byName.clear();
    emitProgress("t1", 42);

    expect(totalRenders()).toBe(1);
    expect(rendersOf("row-1.bin")).toBe(1);
    expect(container.textContent).toContain("42%");
  });

  it("a progress sample in a session-filtered compact list re-renders only that row", async () => {
    // The file-browser footer / TransferView shape: filter the queue by session
    // into a fresh array each render, then render compact rows.
    function SessionRows({ sessionId }: { sessionId: string }) {
      const { queue } = useProjectedTransfers();
      const { handlePause, handleResume, handleCancel, handleRetry } = useTransferControls();
      const removeTransfer = useAppStore((s) => s.removeTransfer);
      const rows = Object.values(queue).filter((t) => t.sessionId === sessionId);
      return (
        <div>
          {rows.map((t) => (
            <TransferEntryRow
              key={t.id}
              entry={t}
              compact
              onPause={handlePause}
              onResume={handleResume}
              onCancel={handleCancel}
              onRetry={handleRetry}
              onRemove={removeTransfer}
            />
          ))}
        </div>
      );
    }

    await act(async () => {
      root.render(
        <TooltipProvider>
          <SessionRows sessionId="sess-a" />
        </TooltipProvider>
      );
    });
    expect(container.querySelectorAll('[data-testid="transfer-row"]')).toHaveLength(ROWS / 2);

    renders.byName.clear();
    emitProgress("t2", 77);
    expect(totalRenders()).toBe(1);
    expect(rendersOf("row-2.bin")).toBe(1);

    // A sample for another session's transfer re-renders none of these rows.
    renders.byName.clear();
    emitProgress("t3", 55);
    expect(totalRenders()).toBe(0);
  });
});
