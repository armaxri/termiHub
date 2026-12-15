/**
 * BackupRestoreDialog result message (#6718): "Credentials restored." is
 * raised once the dialog has closed, so it lands in the toast stack instead of
 * the dialog's inline status line (#5830), which the close would take down.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { recordToastCalls } from "@/test/inlineStatusProbe";
import type { BackupRestorePreview } from "@/types/backup";
import { BackupRestoreDialog } from "./BackupRestoreDialog";

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    readBackupHeader: vi.fn(),
    previewBackupRestore: vi.fn(),
    applyBackupRestore: vi.fn(),
    restartAfterBackupRestore: vi.fn(),
  };
});

import { applyBackupRestore, previewBackupRestore, readBackupHeader } from "@/services/api";

/** A backup holding only credentials. */
const PREVIEW: BackupRestorePreview = {
  createdAt: "2026-11-13T00:00:00Z",
  appVersion: "0.1.0",
  encrypted: true,
  switchedOff: [],
  sections: [],
  credentials: {
    available: true,
    unavailableReason: null,
    preview: {
      createdAt: "t",
      targetMode: "master_password",
      totalCount: 1,
      newCount: 1,
      unchangedCount: 0,
      conflictCount: 0,
      conflicts: [],
      unknownOwnerCount: 0,
    },
  },
};

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
}

/** The dialog under a parent that really closes it, as the settings page does. */
function Host() {
  const [open, setOpen] = useState(true);
  return <BackupRestoreDialog open={open} onOpenChange={setOpen} />;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({
    credentialStoreStatus: { mode: "master_password", status: "unlocked" },
  });
  vi.mocked(openFileDialog).mockResolvedValue("/tmp/termihub-backup.json");
  vi.mocked(readTextFile).mockResolvedValue('{"format":"termihub-backup"}');
  vi.mocked(readBackupHeader).mockResolvedValue({
    createdAt: "2026-11-13T00:00:00Z",
    appVersion: "0.1.0",
    encrypted: false,
    needsPassphrase: false,
  });
  vi.mocked(previewBackupRestore).mockResolvedValue(PREVIEW);
  vi.mocked(applyBackupRestore).mockResolvedValue({
    sections: [],
    credentials: null,
    switchedOff: [],
    restartRequired: false,
    safetyCopy: null,
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("BackupRestoreDialog result message (#6718)", () => {
  it("shows Credentials restored as a toast after the dialog closed", async () => {
    const calls = recordToastCalls(vi.spyOn(toast, "success"));
    await act(async () => root.render(<Host />));
    await click("backup-restore-choose-file");
    await click("backup-restore-preview");
    await click("backup-restore-submit");

    expect(applyBackupRestore).toHaveBeenCalledTimes(1);
    expect(query("backup-restore-submit")).toBeNull();
    expect(calls).toEqual([{ message: "Credentials restored.", inline: false }]);
  });
});
