/**
 * Picking another termiHub file in Restore backup (#6813): the error names what
 * the file is, and the dialog offers the import that file belongs to.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useAppStore } from "@/store/appStore";
import { BackupRestoreDialog } from "./BackupRestoreDialog";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    readBackupHeader: vi.fn(),
    classifyBackupFile: vi.fn(),
  };
});

import { classifyBackupFile, readBackupHeader } from "@/services/api";

const CONNECTIONS_JSON = '{"version":"1","children":[]}';
const CONNECTIONS_MESSAGE =
  "This is a connections export, not a backup. Import it with Import connections in " +
  "Settings ▸ Import & migration.";
const VAULT_MESSAGE =
  "This is a password export from an older termiHub, not a backup. Restore it with " +
  "Restore passwords from an older export in Settings ▸ Backup & restore.";

let container: HTMLDivElement;
let root: Root;
const onOpenChange = vi.fn();

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
}

async function pickWrongFile(message: string, kind: "connectionsExport" | "vaultExport" | null) {
  vi.mocked(readBackupHeader).mockRejectedValue({ kind: "invalidFile", message });
  vi.mocked(classifyBackupFile).mockResolvedValue(kind);
  act(() => root.render(<BackupRestoreDialog open onOpenChange={onOpenChange} />));
  await click("backup-restore-choose-file");
}

describe("BackupRestoreDialog with the wrong kind of file (#6813)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.mocked(openFileDialog).mockResolvedValue("/tmp/connections.json");
    vi.mocked(readTextFile).mockResolvedValue(CONNECTIONS_JSON);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names a connections export and opens Import connections with it", async () => {
    const setImportDialog = vi.fn();
    useAppStore.setState({ setImportDialog });
    await pickWrongFile(CONNECTIONS_MESSAGE, "connectionsExport");
    expect(query("backup-restore-error")?.textContent).toBe(CONNECTIONS_MESSAGE);
    expect(classifyBackupFile).toHaveBeenCalledWith(CONNECTIONS_JSON);
    await click("backup-restore-wrong-file-connections");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(setImportDialog).toHaveBeenCalledWith(true, CONNECTIONS_JSON, "connections.json");
  });

  it("names an older password export and offers to restore its passwords", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "os_keychain", status: "unlocked", storageChosen: true },
    });
    await pickWrongFile(VAULT_MESSAGE, "vaultExport");
    expect(query("backup-restore-error")?.textContent).toBe(VAULT_MESSAGE);
    await click("backup-restore-wrong-file-passwords");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(query("vault-import-title")?.textContent).toBe("Restore passwords from an older export");
  });

  it("offers to set up storage first when passwords cannot be restored", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "none", status: "unavailable", storageChosen: true },
    });
    await pickWrongFile(VAULT_MESSAGE, "vaultExport");
    expect(query("backup-restore-wrong-file-passwords")).toBeNull();
    expect(query("backup-restore-wrong-file-setup-storage")).not.toBeNull();
    expect(query("backup-restore-wrong-file-unavailable")).not.toBeNull();
  });

  it("offers nothing for a file that is no termiHub file", async () => {
    await pickWrongFile("The file is not a termiHub backup.", null);
    expect(query("backup-restore-error")?.textContent).toBe("The file is not a termiHub backup.");
    // A failure line through InlineStatus, with the failure glyph (#8577).
    expect(query("backup-restore-error")?.getAttribute("data-kind")).toBe("error");
    expect(query("backup-restore-error")?.getAttribute("role")).toBe("alert");
    expect(
      query("backup-restore-error")
        ?.querySelector("svg.ui-inline-status__icon")
        ?.getAttribute("class")
    ).toContain("octagon");
    expect(query("backup-restore-wrong-file-connections")).toBeNull();
    expect(query("backup-restore-wrong-file-passwords")).toBeNull();
  });
});
