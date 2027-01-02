/**
 * The Transfers section of Open connections (#9406) is the Transfers panel's
 * own `TransferRows`, fed from the authoritative `transfers` region (#2229):
 * queued, paused, waiting and failed rows are listed, a folder copy is one
 * folder row, the row controls are the panel's, and Cancel all stops every
 * unfinished row, queued ones too.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { ToastFailure } from "@/components/ui";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { ensureTransfersSubscribed } from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";
import {
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { closeMenus, entriesByShiftF10, openMenuEntries, rightClick } from "@/test/rowMenuContract";

const toastFailure = vi.fn();
const transferCancel = vi.fn<(id: string) => Promise<boolean>>();

vi.mock("@/services/api", () => ({
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  focusWindow: vi.fn(() => Promise.resolve()),
  listLocalSessions: vi.fn(() => Promise.resolve([])),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  closeTerminal: vi.fn(() => Promise.resolve()),
  closeAgentSession: vi.fn(() => Promise.resolve()),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
  xServerStatus: vi.fn(() =>
    Promise.resolve({ state: "absent", platform: "linux", managed: false, sessionCount: 0 })
  ),
  xServerStop: vi.fn(() => Promise.resolve()),
  transferPause: vi.fn(() => Promise.resolve(true)),
  transferResume: vi.fn(() => Promise.resolve(true)),
  transferRetry: vi.fn(() => Promise.resolve(true)),
  transferCancel: (id: string) => transferCancel(id),
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      failure: (f: ToastFailure) => toastFailure(f),
    },
  };
});

import { OpenConnectionsModal } from "./OpenConnectionsModal";
import { transferPause, transferResume } from "@/services/api";

const group = { id: "g1", name: "site", destination: "/srv/site" };

function entry(id: string, state: TransferEntry["state"], extra: Partial<TransferEntry> = {}) {
  return fakeTransferEntry(id, { sessionId: "sess-a", name: `${id}.bin`, state, ...extra });
}

/** A mixed queue: one row in every state, and a folder copy of three files. */
const MIXED: TransferEntry[] = [
  entry("moving", "active"),
  entry("held", "paused"),
  entry("waiting", "queued"),
  entry("broken", "failed", { error: "Permission denied" }),
  entry("landed", "completed"),
  entry("stopped", "cancelled"),
  entry("f1", "completed", { group }),
  entry("f2", "active", { group }),
  entry("f3", "queued", { group }),
];

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;

const CANCEL_ALL = '[data-testid="open-connections-transfers-cancel-all"]';
const PAUSE_ALL = '[data-testid="open-connections-transfers-pause-all"]';
const RESUME_ALL = '[data-testid="open-connections-transfers-resume-all"]';

const section = () =>
  document.querySelector<HTMLElement>('[data-testid="open-connections-transfers-section"]');
const rowNames = () =>
  Array.from(
    section()?.querySelectorAll<HTMLElement>('[role="treeitem"][aria-level="1"]') ?? []
  ).map((row) => row.getAttribute("aria-label"));

async function renderModal(entries: TransferEntry[]) {
  transport.seed(transfersView(entries));
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <OpenConnectionsModal open={true} onOpenChange={() => {}} />
      </TooltipProvider>
    );
  });
  await flushSessionRegion();
  await flushAsync();
}

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => (element as HTMLElement).click());
  await flushAsync();
}

installSessionLifecycleHarness();

describe("OpenConnectionsModal — Transfers section (#9406)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    ({ transport, teardown } = installTransferHarness());
    await ensureTransfersSubscribed();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    transferCancel.mockReset().mockResolvedValue(true);
    toastFailure.mockReset();
    vi.mocked(transferPause).mockReset().mockResolvedValue(true);
    vi.mocked(transferResume).mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardown();
  });

  it("lists the open rows with the panel's rows: queued, paused and failed too", async () => {
    await renderModal(MIXED);

    expect(rowNames()).toEqual(
      expect.arrayContaining([
        "moving.bin, transferring",
        "held.bin, paused",
        "waiting.bin, queued",
        "broken.bin, failed",
      ])
    );
    // Done and cancelled rows are not open work: the panel alone keeps them.
    expect(rowNames().some((name) => name?.startsWith("landed.bin"))).toBe(false);
    expect(rowNames().some((name) => name?.startsWith("stopped.bin"))).toBe(false);
    // The panel's row, its controls and its failure line.
    expect(section()?.querySelector('[data-testid="transfer-row-failure"]')).not.toBeNull();
    expect(section()?.querySelector('[data-testid="transfer-retry"]')).not.toBeNull();
    expect(section()?.querySelector('[data-testid="transfer-pause"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="open-connections-transfer"]')).toBeNull();
  });

  it("shows a folder copy as one folder row that keeps its finished files", async () => {
    await renderModal(MIXED);

    const folders = section()?.querySelectorAll('[data-testid="transfer-folder"]') ?? [];
    expect(folders).toHaveLength(1);
    expect(folders[0].getAttribute("aria-label")).toMatch(/^site, /);
    // The folder's files are not listed on their own.
    expect(rowNames().some((name) => name?.startsWith("f2.bin"))).toBe(false);
    expect(rowNames()).toHaveLength(5);
  });

  it("counts the rows and says their states as the panel header does", async () => {
    await renderModal(MIXED);

    const header = section()!.querySelector(".oc-section__header")!;
    expect(header.querySelector(".oc-section__count")?.textContent).toBe("5");
    const summary = header.querySelector(".oc-section__summary")?.textContent ?? "";
    expect(summary).toContain("1 queued");
    expect(summary).toContain("1 paused");
    expect(summary).toContain("1 failed");
  });

  it("cancels one row with the panel's Cancel control", async () => {
    await renderModal([entry("moving", "active")]);

    await click(section()!.querySelector('[data-testid="transfer-cancel"]'));

    expect(transferCancel).toHaveBeenCalledWith("moving");
    expect(transferCancel).toHaveBeenCalledTimes(1);
  });

  it("Cancel all stops every unfinished row, queued ones too", async () => {
    await renderModal(MIXED);

    // Little copied: it goes at once, as the panel's does (#9599).
    await click(document.querySelector(CANCEL_ALL));
    expect(document.querySelector('[data-testid="transfer-cancel-all-dialog-confirm"]')).toBeNull();

    const cancelled = transferCancel.mock.calls.map(([id]) => id).sort();
    expect(cancelled).toEqual(["f2", "f3", "held", "moving", "waiting"]);
    expect(toastFailure).not.toHaveBeenCalled();
  });

  it("Cancel all reports the cancels that failed in one toast", async () => {
    transferCancel.mockImplementation((id) =>
      id === "waiting" ? Promise.reject(new Error("io error")) : Promise.resolve(true)
    );
    await renderModal(MIXED);

    await click(document.querySelector(CANCEL_ALL));

    expect(toastFailure).toHaveBeenCalledTimes(1);
    expect(toastFailure.mock.calls[0][0].title).toBe("Couldn't cancel 1 transfer");
  });

  it("Cancel all asks first when it would discard real work, as the panel does (#9599)", async () => {
    await renderModal([
      entry("big", "active", { transferred: 3 * 1024 ** 3, totalBytes: 4 * 1024 ** 3 }),
      entry("waiting", "queued"),
    ]);

    await click(document.querySelector(CANCEL_ALL));
    expect(transferCancel).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Cancel 2 transfers?");
    expect(document.body.textContent).toContain("3.0 GB already copied will be discarded");

    await click(document.querySelector('[data-testid="transfer-cancel-all-dialog-cancel"]'));
    expect(transferCancel).not.toHaveBeenCalled();

    await click(document.querySelector(CANCEL_ALL));
    await click(document.querySelector('[data-testid="transfer-cancel-all-dialog-confirm"]'));
    expect(transferCancel.mock.calls.map(([id]) => id).sort()).toEqual(["big", "waiting"]);
  });

  it("offers the panel's Pause all and Resume all beside Cancel all (#9651)", async () => {
    await renderModal(MIXED);

    const bulk = section()!.querySelector('[data-testid="open-connections-transfers-bulk"]');
    expect(bulk).not.toBeNull();
    // The panel's order, in the section header, with the danger Cancel all last.
    expect(bulk!.closest(".oc-section__header")).not.toBeNull();
    const ids = Array.from(bulk!.querySelectorAll("button")).map((b) =>
      b.getAttribute("data-testid")
    );
    expect(ids).toEqual([
      "open-connections-transfers-pause-all",
      "open-connections-transfers-resume-all",
      "open-connections-transfers-cancel-all",
    ]);
    expect(bulk!.querySelector(CANCEL_ALL)?.className).toMatch(/ui-btn--danger/);

    // Pause all stops the running and queued rows; Resume all the paused one.
    await click(bulk!.querySelector(PAUSE_ALL));
    expect(
      vi
        .mocked(transferPause)
        .mock.calls.map(([id]) => id)
        .sort()
    ).toEqual(["f2", "f3", "moving", "waiting"]);
    await click(bulk!.querySelector(RESUME_ALL));
    expect(vi.mocked(transferResume).mock.calls.map(([id]) => id)).toEqual(["held"]);
  });

  it("shows Pause all only while something runs and Resume all only while something is paused", async () => {
    await renderModal([entry("held", "paused")]);
    expect(document.querySelector(PAUSE_ALL)).toBeNull();
    expect(document.querySelector(RESUME_ALL)).not.toBeNull();

    await renderModal([entry("moving", "active")]);
    expect(document.querySelector(PAUSE_ALL)).not.toBeNull();
    expect(document.querySelector(RESUME_ALL)).toBeNull();
  });

  it("Pause all reports the pauses that failed in one toast with a Retry", async () => {
    vi.mocked(transferPause).mockImplementation((id) =>
      id === "waiting" ? Promise.reject(new Error("io error")) : Promise.resolve(true)
    );
    await renderModal(MIXED);

    await click(document.querySelector(PAUSE_ALL));

    expect(toastFailure).toHaveBeenCalledTimes(1);
    expect(toastFailure.mock.calls[0][0].title).toBe("Couldn't pause 1 transfer");
    expect(toastFailure.mock.calls[0][0].retry).toBeTypeOf("function");
  });

  it("offers no Cancel all when only failed rows are left", async () => {
    await renderModal([entry("broken", "failed", { error: "Permission denied" })]);

    expect(section()).not.toBeNull();
    expect(document.querySelector(CANCEL_ALL)).toBeNull();
    expect(document.querySelector(PAUSE_ALL)).toBeNull();
    expect(document.querySelector(RESUME_ALL)).toBeNull();
  });

  it("shows no Transfers section when every transfer finished", async () => {
    await renderModal([entry("landed", "completed"), entry("stopped", "cancelled")]);

    expect(section()).toBeNull();
  });

  it("gives its rows the Transfers panel's row menu, inside the dialog (#10183)", async () => {
    await renderModal([entry("broken", "failed", { error: "Permission denied" })]);
    const row = section()!.querySelector<HTMLElement>('[role="treeitem"][aria-level="1"]')!;
    const drawn = row.querySelector<HTMLElement>('[data-testid="transfer-row"]')!;

    rightClick(drawn);
    const menu = document.querySelector<HTMLElement>('[data-testid="transfer-row-menu"]');
    const entries = openMenuEntries();
    // Portaled into the dialog, so its items take the pointer and focus.
    expect(menu?.closest('[role="dialog"]')).not.toBeNull();
    closeMenus();

    expect(entries[0]).toMatch(/^Retry/);
    expect(entries).toContain("Copy error");
    expect(entries[entries.length - 1]).toBe("Remove from list");
    expect(entriesByShiftF10(row)).toEqual(entries);
  });
});
