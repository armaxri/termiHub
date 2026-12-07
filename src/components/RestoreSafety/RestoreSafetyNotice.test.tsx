import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
}));
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    getRestoreSafetyNotice: vi.fn(),
    dismissRestoreSafetyNotice: vi.fn(),
    deleteRestoreSafetyCopy: vi.fn(),
    undoBackupRestore: vi.fn(),
    restartAfterBackupRestore: vi.fn(),
    localOpenFolder: vi.fn(),
  };
});

import {
  deleteRestoreSafetyCopy,
  dismissRestoreSafetyNotice,
  getRestoreSafetyNotice,
  localOpenFolder,
  restartAfterBackupRestore,
  undoBackupRestore,
} from "@/services/api";
import type { RestoreSafetyNotice } from "@/types/backup";
import { useAppStore } from "@/store/appStore";
import { RestoreSafetyNoticeHost } from "./RestoreSafetyNoticeHost";
import { noticeText, partsText, undoConfirmText } from "./RestoreSafetyNotice";

const RESTORED: RestoreSafetyNotice = {
  kind: "restored",
  record: {
    id: "6f1c9d2e-0000-4000-8000-000000006811",
    fileName: "termihub-before-restore-2026-12-07-120000-6f1c9d2e.json",
    createdAt: "2026-12-07T12:00:00Z",
    source: "old-laptop.json",
    sections: ["Connections", "Settings"],
    credentials: true,
  },
  folder: "/cfg/restore-safety",
  path: "/cfg/restore-safety/termihub-before-restore-2026-12-07-120000-6f1c9d2e.json",
};

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(<RestoreSafetyNoticeHost />);
  });
}

function query(id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

async function click(id: string) {
  await act(async () => {
    query(id)!.click();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ unlockDialogOpen: false, recoveryDialogOpen: false });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("restore safety notice texts", () => {
  it("names the parts in a sentence", () => {
    expect(partsText(["Macros"])).toBe("macros");
    expect(partsText(["Connections", "Settings", "Plugins"])).toBe(
      "connections, settings and plugins"
    );
  });

  it("says what was restored, from where, and that it can be undone", () => {
    expect(noticeText(RESTORED)).toBe(
      "Restored connections and settings from old-laptop.json. Your previous setup was saved, so you can undo this restore."
    );
    expect(noticeText({ ...RESTORED, kind: "undone" })).toMatch(/was undone/);
    expect(undoConfirmText(RESTORED)).toMatch(/credentials included.*restarts termiHub/);
  });
});

describe("RestoreSafetyNoticeHost", () => {
  it("shows nothing when there is no notice", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(null);
    await render();
    expect(query("restore-safety-notice")).toBeNull();
  });

  it("waits for the unlock and recovery dialogs", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    useAppStore.setState({ unlockDialogOpen: true });
    await render();
    expect(query("restore-safety-notice")).toBeNull();
  });

  it("undoes the restore after a confirmation and restarts", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    vi.mocked(undoBackupRestore).mockResolvedValue({
      sections: [],
      credentials: null,
      switchedOff: [],
      restartRequired: true,
      safetyCopy: null,
    });
    await render();
    expect(query("restore-safety-message")?.textContent).toMatch(/old-laptop\.json/);
    await click("restore-safety-undo");
    expect(undoBackupRestore).not.toHaveBeenCalled();
    expect(query("restore-safety-message")?.textContent).toMatch(/restarts termiHub/);
    await click("restore-safety-undo-confirm");
    expect(undoBackupRestore).toHaveBeenCalledTimes(1);
    expect(restartAfterBackupRestore).toHaveBeenCalledTimes(1);
  });

  it("shows an undo failure in place", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    vi.mocked(undoBackupRestore).mockRejectedValue({
      kind: "storeLocked",
      message: "Unlock the credential store before importing into it.",
    });
    await render();
    await click("restore-safety-undo");
    await click("restore-safety-undo-confirm");
    expect(query("restore-safety-error")?.textContent).toMatch(/Unlock the credential store/);
    expect(restartAfterBackupRestore).not.toHaveBeenCalled();
  });

  it("shows the file's folder, keeps or deletes the copy", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    await click("restore-safety-show-file");
    expect(localOpenFolder).toHaveBeenCalledWith("/cfg/restore-safety");
    await click("restore-safety-keep");
    expect(dismissRestoreSafetyNotice).toHaveBeenCalledTimes(1);
    expect(query("restore-safety-notice")).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await render();
    await click("restore-safety-delete");
    expect(deleteRestoreSafetyCopy).toHaveBeenCalledTimes(1);
    expect(query("restore-safety-notice")).toBeNull();
  });

  it("reports a finished undo with a single Close", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue({ ...RESTORED, kind: "undone" });
    await render();
    expect(query("restore-safety-undo")).toBeNull();
    await click("restore-safety-close");
    expect(dismissRestoreSafetyNotice).toHaveBeenCalledTimes(1);
  });
});
