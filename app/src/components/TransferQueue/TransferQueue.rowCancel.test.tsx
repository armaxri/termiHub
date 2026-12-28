/**
 * A row's own Cancel, and a folder row's, ask the question Cancel all asks
 * (#9742): a cancel deletes the partial, so one click must not throw away a
 * large one or a started in-place upload. Below the threshold it cancels at
 * once, as before. "Pause instead" keeps every byte.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/api", () => ({
  transferPause: vi.fn(() => Promise.resolve(true)),
  transferResume: vi.fn(() => Promise.resolve(true)),
  transferCancel: vi.fn(() => Promise.resolve(true)),
  transferRetry: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: { ...actual.toast, failure: vi.fn(), info: vi.fn() } };
});

import { TransferQueue } from "./TransferQueue";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { transferCancel, transferPause } from "@/services/api";
import { ensureTransfersSubscribed } from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";
import { flushAsync } from "@/test/flushAsync";

const MB = 1024 ** 2;
const group = { id: "g1", name: "site", destination: "/srv/site" };

function entry(id: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
  return fakeTransferEntry(id, {
    sessionId: "sess-a",
    name: `${id}.mkv`,
    totalBytes: 4096 * MB,
    ...overrides,
  });
}

function file(id: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
  return entry(id, { name: `${id}.html`, path: `/srv/site/${id}.html`, group, ...overrides });
}

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;

async function render(entries: TransferEntry[]) {
  transport.seed(transfersView(entries));
  await act(async () =>
    root.render(
      <TooltipProvider>
        <TransferQueue />
      </TooltipProvider>
    )
  );
  await flushAsync();
}

/** Anywhere in the page: the confirm renders in a portal. */
const byTestId = (testId: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function press(el: Element | null | undefined) {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await flushAsync();
}

/** The Cancel control of the first top row. */
const rowCancel = () =>
  container.querySelector('[data-testid="transfer-row"] [data-testid="transfer-cancel"]');
const folderCancel = () =>
  container.querySelector(
    '[data-testid="transfer-folder"] [data-testid="transfer-row"] [data-testid="transfer-cancel"]'
  );

const cancelled = () =>
  vi
    .mocked(transferCancel)
    .mock.calls.map(([id]) => id)
    .sort();

describe("row and folder row Cancel confirm (#9742)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    ({ transport, teardown } = installTransferHarness());
    await ensureTransfersSubscribed();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardown();
  });

  it("cancels a 10 MB row at once", async () => {
    await render([entry("small", { transferred: 10 * MB })]);

    await press(rowCancel());

    expect(byTestId("transfer-cancel-dialog-confirm")).toBeNull();
    expect(cancelled()).toEqual(["small"]);
  });

  it("asks before a 150 MB row discards its partial, naming the file and the bytes", async () => {
    await render([entry("video", { transferred: 150 * MB })]);

    await press(rowCancel());

    expect(transferCancel).not.toHaveBeenCalled();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Cancel “video.mkv”?");
    expect(text).toContain("150.0 MB already copied will be discarded");
    expect(byTestId("transfer-cancel-dialog-confirm")?.textContent).toBe("Cancel transfer");
    expect(byTestId("transfer-cancel-dialog-cancel")?.textContent).toBe("Keep transferring");
    expect(byTestId("transfer-cancel-dialog-alternate")?.textContent).toBe("Pause instead");
  });

  it("cancels the row once confirmed", async () => {
    await render([entry("video", { transferred: 150 * MB }), entry("other", { transferred: 0 })]);

    await press(rowCancel());
    await press(byTestId("transfer-cancel-dialog-confirm"));

    expect(cancelled()).toEqual(["video"]);
  });

  it("Pause instead pauses the row and cancels nothing", async () => {
    await render([entry("video", { transferred: 150 * MB })]);

    await press(rowCancel());
    await press(byTestId("transfer-cancel-dialog-alternate"));

    expect(vi.mocked(transferPause).mock.calls).toEqual([["video"]]);
    expect(transferCancel).not.toHaveBeenCalled();
    expect(byTestId("transfer-cancel-dialog-confirm")).toBeNull();
  });

  it("Escape keeps the transfer running", async () => {
    await render([entry("video", { transferred: 150 * MB })]);

    await press(rowCancel());
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    await flushAsync();

    expect(byTestId("transfer-cancel-dialog-confirm")).toBeNull();
    expect(transferCancel).not.toHaveBeenCalled();
    expect(transferPause).not.toHaveBeenCalled();
  });

  it("offers no Pause instead for a row that is already paused", async () => {
    await render([entry("video", { state: "paused", transferred: 150 * MB })]);

    await press(rowCancel());

    expect(byTestId("transfer-cancel-dialog-confirm")).not.toBeNull();
    expect(byTestId("transfer-cancel-dialog-alternate")).toBeNull();
  });

  it("asks for a started in-place upload, however little it wrote", async () => {
    await render([
      entry("site", { direction: "upload", inPlace: true, name: "index.html", transferred: 10 }),
    ]);

    await press(rowCancel());

    expect(document.body.textContent).toContain(
      "“index.html” may be left partly written on the server"
    );
    expect(transferCancel).not.toHaveBeenCalled();
  });

  it("asks before a folder row cancels files that copied a lot together", async () => {
    await render([
      file("a", { state: "active", transferred: 80 * MB }),
      file("b", { state: "paused", transferred: 70 * MB }),
      file("c", { state: "queued", transferred: 0 }),
      file("d", { state: "completed", transferred: 900 * MB }),
    ]);

    await press(folderCancel());

    expect(transferCancel).not.toHaveBeenCalled();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Cancel folder “site”?");
    expect(text).toContain("150.0 MB already copied will be discarded");
    expect(byTestId("transfer-cancel-dialog-confirm")?.textContent).toBe("Cancel transfers");

    await press(byTestId("transfer-cancel-dialog-confirm"));
    expect(cancelled()).toEqual(["a", "b", "c"]);
  });

  it("Pause instead on a folder row pauses its running and queued files", async () => {
    await render([
      file("a", { state: "active", transferred: 200 * MB }),
      file("c", { state: "queued", transferred: 0 }),
    ]);

    await press(folderCancel());
    await press(byTestId("transfer-cancel-dialog-alternate"));

    const paused = vi
      .mocked(transferPause)
      .mock.calls.map(([id]) => id)
      .sort();
    expect(paused).toEqual(["a", "c"]);
    expect(transferCancel).not.toHaveBeenCalled();
  });

  it("a folder row that copied little cancels at once", async () => {
    await render([file("a", { transferred: 5 * MB }), file("b", { state: "queued" })]);

    await press(folderCancel());

    expect(byTestId("transfer-cancel-dialog-confirm")).toBeNull();
    expect(cancelled()).toEqual(["a", "b"]);
  });
});
