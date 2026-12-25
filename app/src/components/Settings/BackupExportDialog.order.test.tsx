import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { save } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "@/store/appStore";
import type { BackupSectionInfo } from "@/types/backup";
import { BackupExportDialog, type BackupSaved } from "./BackupExportDialog";
import { BACKUP_CANCELED_TEXT, WITHOUT_PASSWORDS_LABEL } from "./BackupExportStatus";
import { OS_AUTH_AVAILABLE, OS_AUTH_UNAVAILABLE } from "@/test/osAuthFixtures";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    listBackupSections: vi.fn(),
    exportBackup: vi.fn(),
    saveBackupFile: vi.fn(),
    unlockCredentialStore: vi.fn(),
    getOsAuthInfo: vi.fn(),
    localOpenFolder: vi.fn(),
  };
});

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  };
});

import { toast } from "@/components/ui";
import {
  exportBackup,
  getOsAuthInfo,
  listBackupSections,
  saveBackupFile,
  unlockCredentialStore,
} from "@/services/api";

const PASSPHRASE = "correct horse battery staple";
const MASTER = "master-pw-8703";
const TARGET = "/tmp/out/termihub-backup.json";
const BACKUP_JSON = '{"format":"termihub-backup"}';

const SECTIONS: BackupSectionInfo[] = [
  {
    id: "connections",
    label: "Connections",
    description: "Saved connections",
    containsSecrets: false,
    requiresEncryption: false,
    present: true,
    itemCount: 1,
  },
];

let container: HTMLDivElement;
let root: Root;
let calls: string[];
let onSaved: ReturnType<typeof vi.fn<(saved: BackupSaved) => void>>;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function setInputValue(testId: string, value: string) {
  const input = query(testId) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
  await act(async () => {});
}

async function renderDialog(
  mode: "master_password" | "os_keychain",
  status: "locked" | "unlocked" = "unlocked"
) {
  useAppStore.setState({ credentialStoreStatus: { mode, status } });
  await act(async () => {
    root.render(<BackupExportDialog open onOpenChange={() => {}} onSaved={onSaved} />);
  });
  await act(async () => {});
}

/** Fill every step up to the last one; the master password only in that mode. */
async function fillSteps(mode: "master_password" | "os_keychain") {
  await click("backup-export-next");
  setInputValue("backup-export-passphrase", PASSPHRASE);
  setInputValue("backup-export-confirm", PASSPHRASE);
  if (mode === "master_password") {
    await click("backup-export-next");
    setInputValue("backup-export-master-password", MASTER);
  }
}

describe("BackupExportDialog: picker, then auth, then write (#8703)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    calls = [];
    onSaved = vi.fn<(saved: BackupSaved) => void>();
    vi.mocked(listBackupSections).mockResolvedValue(SECTIONS);
    vi.mocked(getOsAuthInfo).mockResolvedValue(OS_AUTH_UNAVAILABLE);
    vi.mocked(save).mockImplementation(async () => {
      calls.push("picker");
      return TARGET;
    });
    vi.mocked(unlockCredentialStore).mockImplementation(async () => {
      calls.push("unlock");
    });
    vi.mocked(exportBackup).mockImplementation(async (options) => {
      calls.push(options.includeCredentials ? "auth+export" : "export");
      return {
        json: BACKUP_JSON,
        sections: ["connections"],
        credentialCount: options.includeCredentials ? 2 : null,
        warnings: [],
      };
    });
    vi.mocked(saveBackupFile).mockImplementation(async () => {
      calls.push("write");
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("asks for the master password once: the typed one unlocks a locked store", async () => {
    const requestUnlock = vi.fn(async () => true);
    useAppStore.setState({ requestUnlock });
    await renderDialog("master_password", "locked");
    await fillSteps("master_password");
    await click("backup-export-submit");

    expect(requestUnlock).not.toHaveBeenCalled();
    expect(unlockCredentialStore).toHaveBeenCalledWith(MASTER);
    expect(vi.mocked(exportBackup).mock.calls[0][2]).toBe(MASTER);
    expect(calls).toEqual(["picker", "unlock", "auth+export", "write"]);
  });

  it("does not unlock again when the store is already unlocked", async () => {
    await renderDialog("master_password", "unlocked");
    await fillSteps("master_password");
    await click("backup-export-submit");

    expect(unlockCredentialStore).not.toHaveBeenCalled();
    expect(calls).toEqual(["picker", "auth+export", "write"]);
  });

  it("shows a wrong master password in the dialog and writes nothing", async () => {
    vi.mocked(unlockCredentialStore).mockRejectedValueOnce("Incorrect master password");
    await renderDialog("master_password", "locked");
    await fillSteps("master_password");
    await click("backup-export-submit");

    expect(query("backup-export-error")?.textContent).toMatch(/Incorrect master password/);
    expect(exportBackup).not.toHaveBeenCalled();
    expect(saveBackupFile).not.toHaveBeenCalled();
  });

  it("picks the file before the system-auth sheet, then writes", async () => {
    vi.mocked(getOsAuthInfo).mockResolvedValue(OS_AUTH_AVAILABLE);
    await renderDialog("os_keychain");
    await fillSteps("os_keychain");
    await click("backup-export-submit");

    expect(calls).toEqual(["picker", "auth+export", "write"]);
    expect(saveBackupFile).toHaveBeenCalledWith(TARGET, BACKUP_JSON);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("a cancelled picker skips the auth and says so in the dialog, not in a toast", async () => {
    vi.mocked(getOsAuthInfo).mockResolvedValue(OS_AUTH_AVAILABLE);
    vi.mocked(save).mockResolvedValue(null);
    await renderDialog("os_keychain");
    await fillSteps("os_keychain");
    await click("backup-export-submit");

    expect(exportBackup).not.toHaveBeenCalled();
    expect(unlockCredentialStore).not.toHaveBeenCalled();
    expect(saveBackupFile).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    const notice = query("backup-export-notice");
    expect(notice?.textContent).toBe(BACKUP_CANCELED_TEXT);
    expect(notice?.getAttribute("data-kind")).toBe("info");
    expect(query("backup-export-title")).not.toBeNull();
  });

  it("a cancelled auth offers Back up without passwords, which saves without credentials", async () => {
    vi.mocked(getOsAuthInfo).mockResolvedValue(OS_AUTH_AVAILABLE);
    vi.mocked(exportBackup).mockRejectedValueOnce({
      kind: "reauthFailed",
      message: "System authentication was cancelled — nothing was exported.",
    });
    await renderDialog("os_keychain");
    await fillSteps("os_keychain");
    await click("backup-export-submit");

    expect(saveBackupFile).not.toHaveBeenCalled();
    expect(query("backup-export-error")?.textContent).toMatch(/cancelled/);
    const offer = query("backup-export-without-passwords");
    expect(offer?.textContent).toBe(WITHOUT_PASSWORDS_LABEL);

    await click("backup-export-without-passwords");

    // The picker is not asked again: the file already chosen is used.
    expect(save).toHaveBeenCalledTimes(1);
    expect(exportBackup).toHaveBeenLastCalledWith(
      { sections: ["connections"], includeCredentials: false, encrypt: true },
      PASSPHRASE,
      null
    );
    expect(saveBackupFile).toHaveBeenCalledWith(TARGET, BACKUP_JSON);
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: TARGET,
        message: expect.not.stringMatching(/credential/),
      })
    );
  });

  it("offers no way out for an error that is not the system-auth sheet", async () => {
    vi.mocked(getOsAuthInfo).mockResolvedValue(OS_AUTH_AVAILABLE);
    vi.mocked(exportBackup).mockRejectedValueOnce({ kind: "other", message: "Disk on fire" });
    await renderDialog("os_keychain");
    await fillSteps("os_keychain");
    await click("backup-export-submit");

    expect(query("backup-export-error")?.textContent).toBe("Disk on fire");
    expect(query("backup-export-without-passwords")).toBeNull();
  });
});
