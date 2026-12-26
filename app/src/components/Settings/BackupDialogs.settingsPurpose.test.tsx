/**
 * "Export settings…" / "Import settings…" (#8987): the shared Back up and
 * Restore dialogs read as settings dialogs when opened for the settings alone —
 * settings titles, a `termihub-settings-<date>.json` file, no passphrase by
 * default while nothing needs one, and one line on why termiHub restarts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { open as openFileDialog, save } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useAppStore } from "@/store/appStore";
import type { BackupRestorePreview, BackupSectionInfo } from "@/types/backup";
import { OS_AUTH_AVAILABLE } from "@/test/osAuthFixtures";
import { BackupExportDialog, SETTINGS_ONLY_SECTIONS } from "./BackupExportDialog";
import { BackupRestoreDialog } from "./BackupRestoreDialog";
import { defaultBackupFileName } from "./backupDialogPurpose";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    listBackupSections: vi.fn(),
    exportBackup: vi.fn(),
    saveBackupFile: vi.fn(),
    getOsAuthInfo: vi.fn(),
    readBackupHeader: vi.fn(),
    previewBackupRestore: vi.fn(),
    applyBackupRestore: vi.fn(),
    restartAfterBackupRestore: vi.fn(),
  };
});

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), failure: vi.fn() },
  };
});

import { toast } from "@/components/ui";
import {
  exportBackup,
  getOsAuthInfo,
  listBackupSections,
  previewBackupRestore,
  readBackupHeader,
} from "@/services/api";

function section(id: string, label: string): BackupSectionInfo {
  return {
    id,
    label,
    description: label,
    containsSecrets: false,
    requiresEncryption: false,
    present: true,
    itemCount: 1,
  };
}

const SETTINGS_PREVIEW: BackupRestorePreview = {
  createdAt: "2026-12-25T00:00:00Z",
  appVersion: "0.1.0",
  encrypted: false,
  switchedOff: [],
  credentials: null,
  sections: [
    {
      id: "settings",
      label: "Settings",
      status: "ok",
      message: null,
      schemaVersion: 1,
      supportedVersion: 1,
      supportsMerge: false,
      itemCount: 1,
      currentCount: 1,
      newCount: 0,
      conflictCount: 0,
      conflictNames: [],
      unchangedCount: 0,
      conflictsKeepExisting: false,
      notes: [],
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

const isChecked = (testId: string) => q(testId)?.getAttribute("aria-checked") === "true";

async function click(testId: string) {
  await act(async () => {
    q(testId)!.click();
  });
  await act(async () => {});
}

async function renderExport(purpose?: "settings") {
  await act(async () => {
    root.render(
      <BackupExportDialog
        open
        onOpenChange={() => {}}
        preset={purpose ? SETTINGS_ONLY_SECTIONS : undefined}
        purpose={purpose}
      />
    );
  });
  await act(async () => {});
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  useAppStore.setState({ credentialStoreStatus: { mode: "os_keychain", status: "unlocked" } });
  vi.mocked(getOsAuthInfo).mockResolvedValue(OS_AUTH_AVAILABLE);
  vi.mocked(listBackupSections).mockResolvedValue([
    section("connections", "Connections"),
    section("settings", "Settings"),
  ]);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("defaultBackupFileName (#8987)", () => {
  it("names the file after what it holds", () => {
    const day = new Date("2026-12-26T10:00:00Z");
    expect(defaultBackupFileName("backup", day)).toBe("termihub-backup-2026-12-26.json");
    expect(defaultBackupFileName("settings", day)).toBe("termihub-settings-2026-12-26.json");
  });
});

describe("Export settings (#8987)", () => {
  it("is titled and worded as a settings export", async () => {
    await renderExport("settings");
    expect(q("backup-export-title")?.textContent).toBe("Export settings");
    expect(q("backup-export-step")?.textContent).toBe("Step 1 of 2 · What to export");
  });

  it("starts without a passphrase while no credentials are included", async () => {
    await renderExport("settings");
    await click("backup-export-next");
    expect(q("backup-export-step")?.textContent).toBe("Step 2 of 2 · Passphrase");
    expect(isChecked("backup-export-plain")).toBe(true);
    expect(q("backup-export-passphrase")).toBeNull();
    expect(q("backup-export-plain-warning")?.textContent).toBe(
      "Without a passphrase, anyone who gets the file can read what it holds."
    );
    expect(q("backup-export-submit")?.textContent).toBe("Save settings…");
  });

  it("locks the file again once credentials are ticked", async () => {
    await renderExport("settings");
    await click("backup-export-credentials");
    await click("backup-export-next");
    expect(isChecked("backup-export-plain")).toBe(false);
    expect((q("backup-export-plain") as HTMLButtonElement).disabled).toBe(true);
    expect(q("backup-export-passphrase")).not.toBeNull();
  });

  it("saves termihub-settings-<date>.json without a passphrase", async () => {
    vi.mocked(exportBackup).mockResolvedValue({
      json: "{}",
      sections: ["settings"],
      credentialCount: null,
      warnings: [],
    });
    vi.mocked(save).mockResolvedValue("/tmp/out/termihub-settings-2026-12-26.json");
    await renderExport("settings");
    await click("backup-export-next");
    await click("backup-export-submit");
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/^termihub-settings-\d{4}-\d{2}-\d{2}\.json$/),
      })
    );
    expect(exportBackup).toHaveBeenCalledWith(
      { sections: ["settings"], includeCredentials: false, encrypt: false },
      null,
      null
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Settings saved to termihub-settings-2026-12-26.json — settings.",
      expect.anything()
    );
  });

  it("leaves a full backup as it was: Back up, locked, termihub-backup-<date>.json", async () => {
    vi.mocked(save).mockResolvedValue(null);
    await renderExport();
    expect(q("backup-export-title")?.textContent).toBe("Back up");
    await click("backup-export-credentials");
    await click("backup-export-next");
    expect(isChecked("backup-export-plain")).toBe(false);
    expect(q("backup-export-submit")?.textContent).toBe("Save backup…");
  });
});

describe("Import settings (#8987)", () => {
  beforeEach(() => {
    vi.mocked(openFileDialog).mockResolvedValue("/tmp/termihub-settings-2026-12-26.json");
    vi.mocked(readTextFile).mockResolvedValue('{"format":"termihub-backup"}');
    vi.mocked(readBackupHeader).mockResolvedValue({
      createdAt: "2026-12-25T00:00:00Z",
      appVersion: "0.1.0",
      encrypted: false,
      needsPassphrase: false,
    });
    vi.mocked(previewBackupRestore).mockResolvedValue(SETTINGS_PREVIEW);
  });

  async function renderRestore(purpose?: "settings") {
    await act(async () => {
      root.render(
        <BackupRestoreDialog
          open
          onOpenChange={() => {}}
          preset={purpose ? SETTINGS_ONLY_SECTIONS : undefined}
          purpose={purpose}
        />
      );
    });
  }

  it("is titled and worded as a settings import", async () => {
    await renderRestore("settings");
    expect(q("backup-restore-title")?.textContent).toBe("Import settings");
    expect(q("backup-restore-lead")?.textContent).toBe(
      "Nothing is changed until you review the file and confirm the import."
    );
  });

  it("says in one line that settings load on restart", async () => {
    await renderRestore("settings");
    await click("backup-restore-choose-file");
    await click("backup-restore-preview");
    expect(q("backup-restore-restart-note")?.textContent).toBe(
      "Settings load on restart. termiHub asks first if open work would end."
    );
    expect(q("backup-restore-submit")?.textContent).toBe("Import and restart");
  });

  it("leaves Restore backup as it was", async () => {
    await renderRestore();
    expect(q("backup-restore-title")?.textContent).toBe("Restore backup");
    await click("backup-restore-choose-file");
    await click("backup-restore-preview");
    await click("backup-restore-include-settings");
    expect(q("backup-restore-restart-note")?.textContent).toBe(
      "termiHub restarts to finish the restore, and asks first if open work would end."
    );
    expect(q("backup-restore-submit")?.textContent).toBe("Restore and restart");
  });
});
