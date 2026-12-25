import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useAppStore } from "@/store/appStore";
import { OlderPasswordImport } from "./OlderPasswordImport";
import {
  KEYCHAIN_EXPORT_CHECKING_REASON,
  keychainExportUnavailableReason,
  keychainExportReason,
} from "./keychainExport";
import { OS_AUTH_AVAILABLE, OS_AUTH_UNAVAILABLE } from "@/test/osAuthFixtures";
import { importSummary } from "./CredentialVaultImportDialog";
import { recordToastCalls } from "@/test/inlineStatusProbe";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    previewCredentialVaultImport: vi.fn(),
    importCredentialVault: vi.fn(),
  };
});

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  };
});

import { importCredentialVault, previewCredentialVaultImport } from "@/services/api";
import { toast } from "@/components/ui";

const mockedPreview = vi.mocked(previewCredentialVaultImport);
const mockedImport = vi.mocked(importCredentialVault);
const mockedOpen = vi.mocked(openFileDialog);
const mockedRead = vi.mocked(readTextFile);
const mockedToast = vi.mocked(toast);

const PASSPHRASE = "correct horse battery staple";
const VAULT_JSON = '{"format":"termihub-credential-vault","formatVersion":1}';

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function setInputValue(testId: string, value: string) {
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

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
}

function render(mode: "master_password" | "os_keychain" | "none", status = "unlocked") {
  useAppStore.setState({
    credentialStoreStatus: {
      mode,
      status: status as "unlocked" | "locked" | "unavailable",
    },
  });
  act(() => root.render(<OlderPasswordImport />));
}

describe("OlderPasswordImport (#5860)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("says why nothing can be restored while passwords are not saved", () => {
    render("none");
    expect(query("older-password-import-btn")).toBeNull();
    expect(query("older-password-import-unavailable")?.textContent).toMatch(
      /^Passwords aren't saved — choose .+ to restore them\.$/
    );
  });

  it("asks for a master password before one is set", () => {
    render("master_password", "unavailable");
    expect(query("older-password-import-btn")).toBeNull();
    expect(query("older-password-import-unavailable")?.textContent).toBe(
      "Set up a master password first."
    );
  });

  it("never says 'here' without an action while storage is off (#6480)", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    render("none");
    expect(query("older-password-import")?.textContent).not.toContain("here");
    const setup = query("older-password-import-setup-storage") as HTMLButtonElement;
    expect(setup.textContent).toBe("Set up storage…");
    act(() => setup.click());
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "security" });
  });

  it("offers storage setup when no master password is set yet (#6480)", () => {
    render("master_password", "unavailable");
    expect(query("older-password-import-setup-storage")).not.toBeNull();
  });

  it("shows no storage setup while passwords can be restored (#6480)", () => {
    render("os_keychain");
    expect(query("older-password-import-setup-storage")).toBeNull();
    expect(query("older-password-import-btn")).not.toBeNull();
  });

  it("leads with the old button's name, Export vault", () => {
    render("os_keychain");
    expect(query("older-password-import")?.textContent).toContain(
      "Have a file from Export vault in an older termiHub?"
    );
  });

  it("opens the restore in OS Keychain mode, without the word vault", async () => {
    render("os_keychain");
    await click("older-password-import-btn");
    expect(query("vault-import-title")?.textContent).toBe("Restore passwords from an older export");
    const dialog = query("vault-import-title")!.closest("[role='dialog']")!;
    expect(dialog.textContent).toContain("Secret Service keyring");
    expect(dialog.textContent?.toLowerCase()).not.toContain("vault");
  });

  it("unlocks a locked store first, and opens nothing when that is cancelled", async () => {
    const requestUnlock = vi.fn().mockResolvedValue(false);
    useAppStore.setState({ requestUnlock });
    render("master_password", "locked");
    await click("older-password-import-btn");
    expect(requestUnlock).toHaveBeenCalledTimes(1);
    expect(query("vault-import-title")).toBeNull();
  });

  describe("import", () => {
    async function openAndPickFile() {
      mockedOpen.mockResolvedValue("/backups/vault.json");
      mockedRead.mockResolvedValue(VAULT_JSON);
      render("master_password");
      await click("older-password-import-btn");
      await click("vault-import-choose-file");
      setInputValue("vault-import-passphrase", PASSPHRASE);
    }

    it("shows a clear error for a wrong passphrase and imports nothing", async () => {
      mockedPreview.mockRejectedValue({
        kind: "wrongPassphrase",
        message: "Wrong passphrase, or the file has been modified or corrupted.",
      });
      await openAndPickFile();

      await click("vault-import-preview");

      expect(query("vault-import-error")?.textContent).toMatch(/Wrong passphrase/);
      expect(query("vault-import-preview-panel")).toBeNull();
      expect(mockedImport).not.toHaveBeenCalled();
    });

    it("previews conflicts and imports with the chosen strategy", async () => {
      mockedPreview.mockResolvedValue({
        createdAt: "2026-09-26T00:00:00Z",
        targetMode: "master_password",
        totalCount: 3,
        newCount: 1,
        unchangedCount: 1,
        conflictCount: 1,
        conflicts: [{ connectionId: "c1", credentialType: "password", ownerName: "Prod DB" }],
        unknownOwnerCount: 0,
      });
      mockedImport.mockResolvedValue({
        importedCount: 1,
        overwrittenCount: 1,
        skippedCount: 0,
        unchangedCount: 1,
      });
      const calls = recordToastCalls(mockedToast.success);
      await openAndPickFile();
      expect(query("vault-import-file-name")?.textContent).toBe("vault.json");

      await click("vault-import-preview");

      expect(mockedPreview).toHaveBeenCalledWith(VAULT_JSON, PASSPHRASE);
      expect(query("vault-import-conflicts")?.textContent).toContain("Prod DB — Password");
      expect(query("vault-import-count-conflicts")?.textContent).toBe(
        "1 differs from what is saved here"
      );
      // The shared conflict choice (#8702): its names list sits behind "Which one differs".
      expect(query("vault-import-conflicts-names")?.querySelector("summary")?.textContent).toBe(
        "Which one differs"
      );
      expect(mockedImport).not.toHaveBeenCalled();

      await click("vault-import-conflicts-overwrite");
      expect(query("vault-import-conflicts-warning")).not.toBeNull();
      await click("vault-import-submit");

      expect(mockedImport).toHaveBeenCalledWith(VAULT_JSON, PASSPHRASE, "overwrite");
      // Raised once the dialog closed, not into its status line (#6718).
      expect(query("vault-import-submit")).toBeNull();
      expect(calls).toEqual([
        {
          message:
            "Passwords restored: 1 credential imported, 1 overwritten, 1 already up to date.",
          inline: false,
        },
      ]);
    });

    it("shows Restore as the primary action right after a successful Preview (#8403)", async () => {
      mockedPreview.mockResolvedValue({
        createdAt: "2026-09-26T00:00:00Z",
        targetMode: "master_password",
        totalCount: 3,
        newCount: 1,
        unchangedCount: 0,
        conflictCount: 2,
        conflicts: [
          { connectionId: "c1", credentialType: "password", ownerName: "Prod DB" },
          { connectionId: "c2", credentialType: "password", ownerName: "Stage DB" },
        ],
        unknownOwnerCount: 1,
      });
      await openAndPickFile();

      await click("vault-import-preview");

      const restore = query("vault-import-submit")!;
      expect(restore.classList).toContain("ui-btn--primary");
      // Preview's success flash must not carry over to the next step.
      expect(restore.classList).not.toContain("ui-btn--success");
      expect(query("vault-import-count-conflicts")?.textContent).toBe(
        "2 differ from what is saved here"
      );
      expect(query("vault-import-unknown-owners")?.textContent).toMatch(
        /^1 credential belongs to connections/
      );
    });
  });

  it("summarizes a restore", () => {
    expect(
      importSummary({ importedCount: 2, overwrittenCount: 0, skippedCount: 1, unchangedCount: 0 })
    ).toBe("Passwords restored: 2 credentials imported, 1 kept as-is.");
  });
});

describe("keychainExportReason", () => {
  it("names this computer's store and only its own verification method (#7183)", () => {
    expect(keychainExportUnavailableReason("Windows Hello", "windows")).toBe(
      "Exporting from Windows Credential Manager requires Windows Hello, which is not available on this computer."
    );
    const linux = keychainExportUnavailableReason("your account password", "linux");
    expect(linux).toContain("the Secret Service keyring");
    expect(linux).toContain("your account password");
    const mac = keychainExportUnavailableReason("Touch ID or your Mac password", "macos");
    expect(mac).toContain("the macOS Keychain");
    for (const text of [linux, mac]) {
      expect(text).not.toMatch(/Windows Hello|polkit|\//);
    }
    expect(keychainExportUnavailableReason("", "linux")).toContain("system authentication");
  });

  it("puts the backend's method and reason into the refusal", () => {
    const reason = keychainExportReason(OS_AUTH_UNAVAILABLE)!;
    expect(reason).toContain("requires system authentication");
    expect(reason).toContain("No supported system authentication.");
  });

  it("fails closed while the OS capability is unknown", () => {
    expect(keychainExportReason(null)).toBe(KEYCHAIN_EXPORT_CHECKING_REASON);
    expect(keychainExportReason(OS_AUTH_AVAILABLE)).toBeNull();
  });
});
