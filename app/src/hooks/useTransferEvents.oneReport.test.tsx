/**
 * A finished transfer is reported once, in the file browser's summary line,
 * whichever reaches the frontend first: the `transfer-progress` "done" event or
 * the `transfers` region row (#7425, product-run step `transfers.summary.one-place`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

let emit: ((progress: TransferProgress) => void) | undefined;
const unlisten = vi.fn();

vi.mock("@/services/events", () => ({
  onTransferProgress: vi.fn((cb: (progress: TransferProgress) => void) => {
    emit = cb;
    return Promise.resolve(unlisten);
  }),
  onSessionOwnershipChanged: vi.fn(() => Promise.resolve(unlisten)),
}));

// The projected `transfers` region, as both the summary line and the toast read it.
const region = vi.hoisted(() => ({ queue: {} as Record<string, unknown>, minimized: true }));
vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => region,
}));
vi.mock("@/store/transfersBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/transfersBridge")>()),
  currentTransfersView: () => region,
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      failure: vi.fn(),
      info: vi.fn(),
      loading: vi.fn(() => "toast-id"),
      promise: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
}));

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useTransferEvents } from "./useTransferEvents";
import { TransferSummaryChip } from "@/components/TransferQueue";
import { resetTransferSummaries } from "@/components/TransferQueue/transferSummaryVisibility";
import { TooltipProvider, toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { TransferProgress } from "@/services/api";
import type { TransferEntry } from "@/types/transfer";

const SESSION = "sess-a";

const done: TransferProgress = {
  transferId: "t1",
  sessionId: SESSION,
  direction: "download",
  fileName: "summary-me.txt",
  transferred: 5,
  total: 5,
  phase: "done",
};

const completedRow = {
  id: "t1",
  sessionId: SESSION,
  state: "completed",
  localPath: "/tmp/summary-me.txt",
} as unknown as TransferEntry;

let container: HTMLDivElement;
let root: Root;

/** The app root's transfer-event hook plus the browsed session's file-browser summary line. */
function App({ browsedSession }: { browsedSession: string | null }) {
  useTransferEvents();
  return (
    <TooltipProvider>
      <TransferSummaryChip sessionId={browsedSession} />
    </TooltipProvider>
  );
}

async function render(browsedSession: string | null): Promise<void> {
  await act(async () => {
    root.render(<App browsedSession={browsedSession} />);
    await Promise.resolve();
  });
}

/** The region update lands: the row appears and subscribers re-render. */
async function regionDelivers(browsedSession: string | null): Promise<void> {
  region.queue = { t1: completedRow };
  await render(browsedSession);
}

function eventDelivers(): void {
  act(() => emit!(done));
}

/** Every place the finished transfer was reported: toasts plus summary lines. */
function reports(): string[] {
  const toasts = vi.mocked(toast.success).mock.calls.map((c) => `toast: ${String(c[0])}`);
  const lines = Array.from(
    container.querySelectorAll('[data-testid="file-browser-transfer-summary"]')
  ).map((el) => `line: ${el.textContent}`);
  return [...toasts, ...lines];
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  region.queue = {};
  emit = undefined;
  resetTransferSummaries();
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a finished transfer is reported once (#7425)", () => {
  it("event first, region second: only the summary line reports it", async () => {
    await render(SESSION);
    expect(reports()).toEqual([]);

    eventDelivers();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();

    await regionDelivers(SESSION);
    expect(reports()).toEqual(["line: 1 transfer done"]);
  });

  it("region first, event second: only the summary line reports it", async () => {
    await render(SESSION);
    await regionDelivers(SESSION);
    expect(reports()).toEqual(["line: 1 transfer done"]);

    eventDelivers();
    expect(reports()).toEqual(["line: 1 transfer done"]);
  });

  it("with no file browser of that session on screen, the toast is the one report", async () => {
    await render("sess-other");
    eventDelivers();
    await regionDelivers("sess-other");
    expect(reports()).toEqual(["toast: Downloaded summary-me.txt"]);
  });

  it("toasts again once the session's file browser is gone", async () => {
    await render(SESSION);
    await render(null);
    eventDelivers();
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
  });
});
