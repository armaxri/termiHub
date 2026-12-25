/**
 * Restore backup opened on a file picked elsewhere (#8746): the JSON import's
 * "Restore backup…" pivot hands its file over, so the dialog opens past the
 * file pick, names the file and reads it like a fresh pick; "Choose file…"
 * still picks another one through the same path.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useAppStore } from "@/store/appStore";
import type { BackupHeader } from "@/types/backup";
import { BackupRestoreDialog, UNNAMED_FILE_TEXT } from "./BackupRestoreDialog";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    readBackupHeader: vi.fn(),
    classifyBackupFile: vi.fn(),
    previewBackupRestore: vi.fn(),
  };
});

import { classifyBackupFile, previewBackupRestore, readBackupHeader } from "@/services/api";

const BACKUP_TEXT = '{"format":"termihub-backup"}';
const OTHER_TEXT = '{"format":"termihub-backup","other":true}';
const HEADER = {
  createdAt: "2026-12-01T10:00:00Z",
  appVersion: "0.1.0",
  encrypted: true,
  needsPassphrase: true,
} as BackupHeader;

let container: HTMLDivElement;
let root: Root;
const onOpenChange = vi.fn();

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function render(initialFile: { name: string; text: string } | null, open = true) {
  await act(async () => {
    root.render(
      <BackupRestoreDialog open={open} onOpenChange={onOpenChange} initialFile={initialFile} />
    );
  });
  await settle();
}

describe("BackupRestoreDialog opened on a picked file (#8746)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens past the file pick with the file named and its header read", async () => {
    vi.mocked(readBackupHeader).mockResolvedValue(HEADER);
    await render({ name: "termihub-backup.json", text: BACKUP_TEXT });

    expect(openFileDialog).not.toHaveBeenCalled();
    expect(readBackupHeader).toHaveBeenCalledWith(BACKUP_TEXT);
    expect(query("backup-restore-file-name")?.textContent).toBe("termihub-backup.json");
    expect(query("backup-restore-header")?.textContent).toContain("by termiHub 0.1.0");
    expect(query("backup-restore-passphrase")).not.toBeNull();
    expect((query("backup-restore-preview") as HTMLButtonElement).disabled).toBe(false);
  });

  it("previews the handed-over file with the passphrase, like a fresh pick", async () => {
    vi.mocked(readBackupHeader).mockResolvedValue({ ...HEADER, needsPassphrase: false });
    vi.mocked(previewBackupRestore).mockResolvedValue({
      createdAt: HEADER.createdAt,
      appVersion: "0.1.0",
      encrypted: false,
      sections: [],
      credentials: null,
      switchedOff: [],
    } as never);
    await render({ name: "termihub-backup.json", text: BACKUP_TEXT });

    await act(async () => {
      query("backup-restore-preview")!.click();
    });
    await settle();

    expect(previewBackupRestore).toHaveBeenCalledWith(BACKUP_TEXT, null);
    expect(query("backup-restore-preview-origin")?.textContent).toContain("termihub-backup.json");
  });

  it("checks a handed-over file the same way and offers the import it belongs to", async () => {
    vi.mocked(readBackupHeader).mockRejectedValue({
      kind: "invalidFile",
      message: "Not a backup.",
    });
    vi.mocked(classifyBackupFile).mockResolvedValue("connectionsExport");
    await render({ name: "connections.json", text: '{"version":"1"}' });
    await settle();

    expect(query("backup-restore-error")?.textContent).toBe("Not a backup.");
    expect(query("backup-restore-wrong-file-connections")).not.toBeNull();
  });

  it("still picks another file through Choose file", async () => {
    vi.mocked(readBackupHeader)
      .mockResolvedValueOnce(HEADER)
      .mockResolvedValueOnce({ ...HEADER, needsPassphrase: false, encrypted: false });
    vi.mocked(openFileDialog).mockResolvedValue("/tmp/other-backup.json");
    vi.mocked(readTextFile).mockResolvedValue(OTHER_TEXT);
    await render({ name: "termihub-backup.json", text: BACKUP_TEXT });

    await act(async () => {
      query("backup-restore-choose-file")!.click();
    });
    await settle();

    expect(readBackupHeader).toHaveBeenLastCalledWith(OTHER_TEXT);
    expect(query("backup-restore-file-name")?.textContent).toBe("other-backup.json");
    expect(query("backup-restore-header")?.textContent).toContain("not encrypted");
    expect(query("backup-restore-passphrase")).toBeNull();
  });

  it("names a file handed over without a name instead of claiming none", async () => {
    vi.mocked(readBackupHeader).mockResolvedValue(HEADER);
    await render({ name: "", text: BACKUP_TEXT });
    expect(query("backup-restore-file-name")?.textContent).toBe(UNNAMED_FILE_TEXT);
  });

  it("opens empty without a handed-over file", async () => {
    await render(null);
    expect(readBackupHeader).not.toHaveBeenCalled();
    expect(query("backup-restore-file-name")?.textContent).toBe("No file selected");
    expect((query("backup-restore-preview") as HTMLButtonElement).disabled).toBe(true);
  });
});
