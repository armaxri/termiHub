/**
 * "Load more" in the session file browser (#7747): a folder over the 50,000
 * entries one listing carries shows its first page, and each "Load more"
 * appends the next page until the last one ends the folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  localListDir: vi.fn(),
  sessionListFirstPage: vi.fn(),
  sessionListFilesPage: vi.fn(),
  sessionStat: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  getConnectionTypes: vi.fn(() => Promise.resolve([])),
}));

import { useAppStore } from "./appStore";
import { sessionListFilesPage, sessionListFirstPage } from "@/services/api";
import { currentFileBrowsersView } from "./fileBrowsersBridge";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import type { FileEntry, FileListPage } from "@/types/connection";

function entry(name: string): FileEntry {
  return {
    name,
    path: `/huge/${name}`,
    isDirectory: false,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
    isSymlink: false,
    symlinkTarget: null,
  };
}

function page(names: string[], nextCursor: string | null): FileListPage {
  return { entries: names.map(entry), nextCursor };
}

/** Settle the microtask queue so overlay + reflected dispatch land. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

const shownNames = () => currentFileBrowsersView().session.entries.map((e) => e.name);

setupFileBrowsersRegion();

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.getState().setSessionFileBrowserId("s1");
  vi.clearAllMocks();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("loading more of a session folder over the listing bound", () => {
  it("shows the first page, then appends each next page until the last", async () => {
    vi.mocked(sessionListFirstPage).mockResolvedValueOnce(page(["a", "b"], "2"));
    await useAppStore.getState().navigateSession("s1", "/huge");
    await settle();
    expect(shownNames()).toEqual(["a", "b"]);
    expect(useAppStore.getState().sessionListingMore).toEqual({
      sessionId: "s1",
      path: "/huge",
      nextCursor: "2",
      loading: false,
      error: null,
    });

    vi.mocked(sessionListFilesPage).mockResolvedValueOnce(page(["c", "d"], "4"));
    await useAppStore.getState().loadMoreSession();
    await settle();
    expect(sessionListFilesPage).toHaveBeenLastCalledWith("s1", "/huge", "2");
    expect(shownNames()).toEqual(["a", "b", "c", "d"]);
    expect(useAppStore.getState().sessionListingMore?.nextCursor).toBe("4");

    vi.mocked(sessionListFilesPage).mockResolvedValueOnce(page(["e"], null));
    await useAppStore.getState().loadMoreSession();
    await settle();
    expect(shownNames()).toEqual(["a", "b", "c", "d", "e"]);
    expect(currentFileBrowsersView().session.path).toBe("/huge");
    expect(useAppStore.getState().sessionListingMore).toBeNull();
  });

  it("offers nothing more for a folder one listing carries", async () => {
    vi.mocked(sessionListFirstPage).mockResolvedValueOnce(page(["a"], null));
    await useAppStore.getState().navigateSession("s1", "/huge");
    expect(useAppStore.getState().sessionListingMore).toBeNull();
    await useAppStore.getState().loadMoreSession();
    expect(sessionListFilesPage).not.toHaveBeenCalled();
  });

  it("keeps the shown entries and the cursor when a page fails, so Retry resumes", async () => {
    vi.mocked(sessionListFirstPage).mockResolvedValueOnce(page(["a"], "1"));
    await useAppStore.getState().navigateSession("s1", "/huge");
    await settle();

    vi.mocked(sessionListFilesPage).mockRejectedValueOnce(new Error("link dropped"));
    await useAppStore.getState().loadMoreSession();
    await settle();
    expect(shownNames()).toEqual(["a"]);
    const more = useAppStore.getState().sessionListingMore;
    expect(more?.nextCursor).toBe("1");
    expect(more?.loading).toBe(false);
    expect(more?.error).toContain("link dropped");

    vi.mocked(sessionListFilesPage).mockResolvedValueOnce(page(["b"], null));
    await useAppStore.getState().loadMoreSession();
    await settle();
    expect(sessionListFilesPage).toHaveBeenLastCalledWith("s1", "/huge", "1");
    expect(shownNames()).toEqual(["a", "b"]);
  });

  it("drops a page that lands after the pane moved to another folder", async () => {
    vi.mocked(sessionListFirstPage).mockResolvedValueOnce(page(["a"], "1"));
    await useAppStore.getState().navigateSession("s1", "/huge");
    await settle();

    let resolvePage!: (p: FileListPage) => void;
    vi.mocked(sessionListFilesPage).mockImplementationOnce(
      () => new Promise((resolve) => (resolvePage = resolve))
    );
    const pending = useAppStore.getState().loadMoreSession();
    expect(useAppStore.getState().sessionListingMore?.loading).toBe(true);

    vi.mocked(sessionListFirstPage).mockResolvedValueOnce({
      entries: [{ ...entry("x"), path: "/other/x" }],
      nextCursor: null,
    });
    await useAppStore.getState().navigateSession("s1", "/other");
    resolvePage(page(["b"], null));
    await pending;
    await settle();

    expect(currentFileBrowsersView().session.path).toBe("/other");
    expect(shownNames()).toEqual(["x"]);
    expect(useAppStore.getState().sessionListingMore).toBeNull();
  });
});
