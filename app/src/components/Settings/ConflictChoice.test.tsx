/**
 * One conflict choice for Restore backup and the older-export import (#8702):
 * the same radios, names list and overwrite warning in both dialogs; the
 * wrong-file pivot carries the picked file; both enable Preview by one rule.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useAppStore } from "@/store/appStore";
import type { BackupRestorePreview, BackupSectionPreview } from "@/types/backup";
import type { VaultImportPreview } from "@/types/credential";
import { BackupRestoreDialog } from "./BackupRestoreDialog";
import { OlderPasswordImport } from "./OlderPasswordImport";
import {
  CONFLICT_CHOICE_LABELS,
  conflictOverwriteWarning,
  vaultConflictName,
} from "./ConflictChoice";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    readBackupHeader: vi.fn(),
    classifyBackupFile: vi.fn(),
    previewBackupRestore: vi.fn(),
    applyBackupRestore: vi.fn(),
    restartAfterBackupRestore: vi.fn(),
    previewCredentialVaultImport: vi.fn(),
    importCredentialVault: vi.fn(),
  };
});

vi.mock("@/utils/appRestartGuard", () => ({ confirmAppRestart: vi.fn() }));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  };
});

import {
  applyBackupRestore,
  classifyBackupFile,
  previewBackupRestore,
  previewCredentialVaultImport,
  readBackupHeader,
} from "@/services/api";
import { confirmAppRestart } from "@/utils/appRestartGuard";

const PASSPHRASE = "correct horse battery staple";
const BACKUP_TEXT = '{"format":"termihub-backup"}';
const VAULT_TEXT = '{"format":"termihub-credential-vault","formatVersion":1}';

const VAULT_PREVIEW: VaultImportPreview = {
  createdAt: "2026-09-26T00:00:00Z",
  targetMode: "os_keychain",
  totalCount: 3,
  newCount: 1,
  unchangedCount: 0,
  conflictCount: 2,
  conflicts: [
    { connectionId: "c1", credentialType: "password", ownerName: "Prod DB" },
    { connectionId: "c2", credentialType: "key_passphrase", ownerName: null },
  ],
  unknownOwnerCount: 0,
};

const MACROS: BackupSectionPreview = {
  id: "macros",
  label: "Macros",
  status: "ok",
  message: null,
  schemaVersion: 1,
  supportedVersion: 1,
  supportsMerge: true,
  itemCount: 3,
  currentCount: 2,
  newCount: 1,
  conflictCount: 2,
  conflictNames: ["deploy", "backup db"],
  unchangedCount: 0,
  conflictsKeepExisting: false,
  notes: [],
};

const BACKUP_PREVIEW: BackupRestorePreview = {
  createdAt: "2026-12-25T00:00:00Z",
  appVersion: "0.1.0",
  encrypted: true,
  switchedOff: [],
  sections: [MACROS],
  credentials: { available: true, unavailableReason: null, preview: VAULT_PREVIEW },
};

let container: HTMLDivElement;
let root: Root;

const query = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
}

function typeInto(testId: string, value: string) {
  const input = query(testId) as HTMLInputElement;
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The labels of a choice's radios, in order. */
function radioLabels(base: string): string[] {
  return ["skip", "overwrite"].map(
    (v) => query(`${base}-${v}`)!.closest("label, .ui-radio")?.textContent?.trim() ?? ""
  );
}

/** The names a choice lists. */
function listedNames(testId: string): string[] {
  return Array.from(query(testId)!.querySelectorAll("li")).map((li) => li.textContent ?? "");
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({
    credentialStoreStatus: { mode: "os_keychain", status: "unlocked", storageChosen: true },
  });
  vi.clearAllMocks();
  vi.mocked(readBackupHeader).mockResolvedValue({
    createdAt: "2026-12-25T00:00:00Z",
    appVersion: "0.1.0",
    encrypted: true,
    needsPassphrase: true,
  });
  vi.mocked(previewBackupRestore).mockResolvedValue(BACKUP_PREVIEW);
  vi.mocked(previewCredentialVaultImport).mockResolvedValue(VAULT_PREVIEW);
  vi.mocked(applyBackupRestore).mockResolvedValue({ restartRequired: false } as never);
  vi.mocked(confirmAppRestart).mockResolvedValue(true);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the shared wording (#8702)", () => {
  it("says what is replaced, and whether the safety copy can undo it", () => {
    expect(conflictOverwriteWarning(1, false)).toBe(
      "The one that differs is replaced with the version in the file. This cannot be undone."
    );
    expect(conflictOverwriteWarning(3, true)).toBe(
      "The 3 that differ are replaced with the versions in the file. " +
        "Your current setup is saved first, so you can undo this."
    );
  });

  it("names a credential by owner and kind, falling back to its id", () => {
    expect(VAULT_PREVIEW.conflicts.map(vaultConflictName)).toEqual([
      "Prod DB — Password",
      "c2 — Key passphrase",
    ]);
  });
});

describe("Restore backup uses the shared choice (#8702)", () => {
  async function openPreview() {
    vi.mocked(openFileDialog).mockResolvedValue("/tmp/termihub-backup.json");
    vi.mocked(readTextFile).mockResolvedValue(BACKUP_TEXT);
    act(() => root.render(<BackupRestoreDialog open onOpenChange={() => {}} />));
    await click("backup-restore-choose-file");
    typeInto("backup-restore-passphrase", PASSPHRASE);
    await click("backup-restore-preview");
  }

  it("offers radios, not a select, for a section and for the credentials", async () => {
    await openPreview();
    for (const base of [
      "backup-restore-conflicts-macros",
      "backup-restore-conflicts-credentials",
    ]) {
      expect(query(base)!.querySelector("[role='radiogroup']")).not.toBeNull();
      expect(radioLabels(base)).toEqual([
        CONFLICT_CHOICE_LABELS.skip,
        CONFLICT_CHOICE_LABELS.overwrite,
      ]);
    }
    expect(listedNames("backup-restore-differ-macros")).toEqual(["deploy", "backup db"]);
    expect(listedNames("backup-restore-conflicts-credentials-names")).toEqual([
      "Prod DB — Password",
      "c2 — Key passphrase",
    ]);
  });

  it("warns before replacing, and says the safety copy can undo it", async () => {
    await openPreview();
    expect(query("backup-restore-conflicts-macros-warning")).toBeNull();
    await click("backup-restore-conflicts-macros-overwrite");
    expect(query("backup-restore-conflicts-macros-warning")!.textContent).toBe(
      conflictOverwriteWarning(2, true)
    );
    await click("backup-restore-safety-copy");
    const warning = query("backup-restore-conflicts-macros-warning")!;
    expect(warning.textContent).toBe(conflictOverwriteWarning(2, false));
    expect(warning.className).toBe("credential-vault__warning");
  });

  it("restores with the chosen answer", async () => {
    await openPreview();
    await click("backup-restore-conflicts-macros-overwrite");
    await click("backup-restore-conflicts-credentials-overwrite");
    await click("backup-restore-submit");
    const request = vi.mocked(applyBackupRestore).mock.calls[0][2];
    expect(request.sections).toEqual([{ id: "macros", mode: "merge", conflicts: "overwrite" }]);
    expect(request.credentials).toBe("overwrite");
  });
});

describe("the older-export import uses the shared choice (#8702)", () => {
  async function openPreview() {
    vi.mocked(openFileDialog).mockResolvedValue("/tmp/credential-vault.json");
    vi.mocked(readTextFile).mockResolvedValue(VAULT_TEXT);
    act(() => root.render(<OlderPasswordImport />));
    await click("older-password-import-btn");
    await click("vault-import-choose-file");
    typeInto("vault-import-passphrase", PASSPHRASE);
    await click("vault-import-preview");
  }

  it("shows the same radios, names and warning as Restore backup", async () => {
    await openPreview();
    expect(radioLabels("vault-import-conflicts")).toEqual([
      CONFLICT_CHOICE_LABELS.skip,
      CONFLICT_CHOICE_LABELS.overwrite,
    ]);
    expect(listedNames("vault-import-conflicts-names")).toEqual([
      "Prod DB — Password",
      "c2 — Key passphrase",
    ]);
    await click("vault-import-conflicts-overwrite");
    expect(query("vault-import-conflicts-warning")!.textContent).toBe(
      conflictOverwriteWarning(2, false)
    );
  });
});

describe("the wrong-file pivot carries the picked file (#8702)", () => {
  it("opens the older-export import with the file, so only the passphrase is left", async () => {
    vi.mocked(openFileDialog).mockResolvedValue("/tmp/credential-vault.json");
    vi.mocked(readTextFile).mockResolvedValue(VAULT_TEXT);
    vi.mocked(readBackupHeader).mockRejectedValue({
      kind: "invalidFile",
      message: "This is a password export from an older termiHub, not a backup.",
    });
    vi.mocked(classifyBackupFile).mockResolvedValue("vaultExport");
    act(() => root.render(<BackupRestoreDialog open onOpenChange={() => {}} />));
    await click("backup-restore-choose-file");
    await click("backup-restore-wrong-file-passwords");

    expect(query("vault-import-file-name")!.textContent).toBe("credential-vault.json");
    expect((query("vault-import-preview") as HTMLButtonElement).disabled).toBe(false);
    expect(openFileDialog).toHaveBeenCalledTimes(1);
    typeInto("vault-import-passphrase", PASSPHRASE);
    await click("vault-import-preview");
    expect(previewCredentialVaultImport).toHaveBeenCalledWith(VAULT_TEXT, PASSPHRASE);
  });
});

describe("one Preview rule in both dialogs (#8702)", () => {
  it.each([
    {
      name: "Restore backup",
      render: () => <BackupRestoreDialog open onOpenChange={() => {}} />,
      open: async () => {},
      base: "backup-restore",
      path: "/tmp/termihub-backup.json",
      text: BACKUP_TEXT,
    },
    {
      name: "the older-export import",
      render: () => <OlderPasswordImport />,
      open: () => click("older-password-import-btn"),
      base: "vault-import",
      path: "/tmp/credential-vault.json",
      text: VAULT_TEXT,
    },
  ])(
    "$name: off until a file is chosen, and says so",
    async ({ render, open, base, path, text }) => {
      vi.mocked(openFileDialog).mockResolvedValue(path);
      vi.mocked(readTextFile).mockResolvedValue(text);
      act(() => root.render(render()));
      await open();
      const preview = () => query(`${base}-preview`) as HTMLButtonElement;
      const fileName = query(`${base}-file-name`)!;
      expect(preview().disabled).toBe(true);
      expect(preview().getAttribute("aria-describedby")).toBe(fileName.id);
      expect(fileName.textContent).toBe("No file selected");

      await click(`${base}-choose-file`);
      expect(preview().disabled).toBe(false);
      expect(preview().hasAttribute("aria-describedby")).toBe(false);

      // The passphrase is checked on click, in both.
      await click(`${base}-preview`);
      expect(query(`${base}-error`)!.textContent).toMatch(/^Enter the passphrase/);
    }
  );
});
