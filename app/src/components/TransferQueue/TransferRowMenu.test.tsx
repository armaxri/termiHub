/**
 * A transfer row's menu (#10183): right-click, the row's "…" and Shift+F10
 * open the one row menu every list row has. It repeats the row's state
 * actions and adds Reveal in file browser for a finished upload, the OS
 * file manager for a finished download, Copy error for a failure and the
 * row's paths.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/api", () => ({
  transferPause: vi.fn(() => Promise.resolve(true)),
  transferResume: vi.fn(() => Promise.resolve(true)),
  transferCancel: vi.fn(() => Promise.resolve(true)),
  transferRetry: vi.fn(() => Promise.resolve(true)),
  localOpenFolder: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/revealInFileBrowser", async () => {
  const actual = await vi.importActual<typeof import("@/services/revealInFileBrowser")>(
    "@/services/revealInFileBrowser"
  );
  return { ...actual, revealSessionFileInFileBrowser: vi.fn(() => true) };
});

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { ...actual.toast, failure: vi.fn(), info: vi.fn(), success: vi.fn() },
  };
});

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { TransferQueue } from "./TransferQueue";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { localOpenFolder, transferPause, transferRetry } from "@/services/api";
import { revealSessionFileInFileBrowser } from "@/services/revealInFileBrowser";
import { ensureTransfersSubscribed } from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";
import type { TabContent } from "@/types/terminal";
import { fileManagerActionLabel } from "@/utils/platform";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";
import { flushAsync } from "@/test/flushAsync";
import {
  chooseMenuItem,
  closeMenus,
  entriesByMoreButton,
  entriesByRightClick,
  entriesByShiftF10,
  rightClick,
} from "@/test/rowMenuContract";

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;

const upload = (overrides: Partial<TransferEntry> = {}) =>
  fakeTransferEntry("up", {
    sessionId: "sess-a",
    direction: "upload",
    name: "report.pdf",
    path: "/srv/www/report.pdf",
    state: "completed",
    transferred: 1000,
    percent: 100,
    ...overrides,
  });

const download = (overrides: Partial<TransferEntry> = {}) =>
  fakeTransferEntry("down", {
    sessionId: "sess-a",
    direction: "download",
    name: "app.log",
    path: "/var/log/app.log",
    localPath: "/Users/me/Downloads/app.log",
    state: "completed",
    transferred: 1000,
    percent: 100,
    ...overrides,
  });

const failed = (overrides: Partial<TransferEntry> = {}) =>
  upload({
    id: "bad",
    state: "failed",
    error: "Permission denied (os error 13)",
    percent: 40,
    ...overrides,
  });

function ownerTab(sessionId: string) {
  const tab = { id: "t1", sessionId, contentType: "terminal", title: "web" };
  useAppStore.setState({ tabContent: { t1: tab as unknown as TabContent } });
}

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

/** The keyboard row (tree item) of the transfer named `name`. */
function treeRow(name: string): HTMLElement {
  const rows = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));
  const row = rows.find((r) => r.getAttribute("aria-label")?.startsWith(`${name},`));
  if (!row) throw new Error(`no row ${name}`);
  return row;
}

/** The drawn row inside it: the right-click target. */
const drawnRow = (name: string) =>
  treeRow(name).querySelector<HTMLElement>('[data-testid="transfer-row"]')!;

const menuItem = (testId: string) =>
  document.querySelector<HTMLElement>(`[role="menu"] [data-testid="${testId}"]`);

describe("transfer row menu (#10183)", () => {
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
    closeMenus();
    act(() => root.unmount());
    container.remove();
    teardown();
  });

  it("opens the same menu by right-click, by its … and by Shift+F10", async () => {
    ownerTab("sess-a");
    await render([upload()]);

    const byRightClick = entriesByRightClick(drawnRow("report.pdf"));
    expect(byRightClick.length).toBeGreaterThan(0);
    expect(entriesByMoreButton(treeRow("report.pdf"))).toEqual(byRightClick);
    // Shift+F10 on the focused tree item, the row the arrow keys move to.
    expect(entriesByShiftF10(treeRow("report.pdf"))).toEqual(byRightClick);
  });

  it("offers a finished upload Reveal in file browser and its destination path, Remove last", async () => {
    ownerTab("sess-a");
    await render([upload()]);

    expect(entriesByRightClick(drawnRow("report.pdf"))).toEqual([
      "Reveal in file browser",
      "Copy destination path",
      "---",
      "Remove from list",
    ]);
  });

  it("reveals the uploaded file in its session's file browser", async () => {
    ownerTab("sess-a");
    await render([upload()]);

    rightClick(drawnRow("report.pdf"));
    chooseMenuItem("transfer-menu-reveal-file-browser");

    expect(revealSessionFileInFileBrowser).toHaveBeenCalledWith(
      "sess-a",
      "/srv/www/report.pdf",
      "file"
    );
  });

  it("turns Reveal off, saying why, once the upload's session is closed", async () => {
    await render([upload()]);

    rightClick(drawnRow("report.pdf"));
    const item = menuItem("transfer-menu-reveal-file-browser");
    expect(item?.getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).toContain("The session this file went to is closed.");
  });

  it("offers a finished download the file manager and both paths", async () => {
    await render([download()]);

    expect(entriesByRightClick(drawnRow("app.log"))).toEqual([
      fileManagerActionLabel(),
      "Copy source path",
      "Copy destination path",
      "---",
      "Remove from list",
    ]);
    rightClick(drawnRow("app.log"));
    chooseMenuItem("transfer-menu-reveal-download");
    await flushAsync();
    expect(localOpenFolder).toHaveBeenCalledWith("/Users/me/Downloads");
  });

  it("copies a path in its shown form", async () => {
    await render([download()]);

    rightClick(drawnRow("app.log"));
    chooseMenuItem("transfer-menu-copy-source");
    await flushAsync();

    expect(writeText).toHaveBeenCalledWith("/var/log/app.log");
  });

  it("offers a failure Retry and Copy error, and copies the whole reason", async () => {
    await render([failed()]);

    const entries = entriesByRightClick(drawnRow("report.pdf"));
    // Retry stays, off with its reason: a permission error needs a fix first.
    expect(entries[0]).toMatch(/^Retry/);
    expect(entries).toContain("Copy error");
    expect(entries[entries.length - 1]).toBe("Remove from list");

    rightClick(drawnRow("report.pdf"));
    chooseMenuItem("transfer-menu-copy-error");
    await flushAsync();
    const copied = vi.mocked(writeText).mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("Permission denied (os error 13)");
  });

  it("retries a failure from the menu", async () => {
    await render([failed({ error: "Connection reset by peer" })]);

    rightClick(drawnRow("report.pdf"));
    chooseMenuItem("transfer-menu-retry");
    await flushAsync();

    expect(transferRetry).toHaveBeenCalledWith("bad");
  });

  it("offers a running transfer Pause, then Cancel last", async () => {
    await render([upload({ state: "active", percent: 50, transferred: 500 })]);

    const entries = entriesByRightClick(drawnRow("report.pdf"));
    expect(entries[0]).toBe("Pause");
    expect(entries[entries.length - 1]).toBe("Cancel");

    rightClick(drawnRow("report.pdf"));
    chooseMenuItem("transfer-menu-pause");
    await flushAsync();
    expect(transferPause).toHaveBeenCalledWith("up");
  });

  it("offers a paused transfer Resume", async () => {
    await render([upload({ state: "paused", percent: 50, transferred: 500 })]);

    expect(entriesByRightClick(drawnRow("report.pdf"))[0]).toBe("Resume");
  });
});
