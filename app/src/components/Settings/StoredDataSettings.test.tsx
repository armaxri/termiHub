/**
 * Settings ▸ Stored data (#6814): every kind of stored data shows its count
 * and one action that asks first (a danger confirm naming what goes), leaves
 * everything untouched on Cancel, removes it on confirm and says so in place.
 * The credential store and the trust lists are mocked: no test touches a real
 * keychain.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { AppSettings } from "@/types/connection";
import type { SettingsUpdate } from "./GeneralSettings";

const api = vi.hoisted(() => ({
  sshTrustList: vi.fn(),
  sshTrustForget: vi.fn(() => Promise.resolve(true)),
  rdpTrustList: vi.fn(),
  rdpTrustForget: vi.fn(() => Promise.resolve(true)),
  countSavedCredentials: vi.fn(),
  countAllSavedCredentials: vi.fn(),
  deleteAllSavedCredentials: vi.fn(() => Promise.resolve(5)),
  getConfigDir: vi.fn(() => Promise.resolve("/home/me/.config/termihub")),
  listConfigFiles: vi.fn(() => Promise.resolve([])),
  localOpenFolder: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/api", () => api);

const networkApi = vi.hoisted(() => ({
  listNetworkToolRuns: vi.fn(() => Promise.resolve([])),
  recordNetworkToolRun: vi.fn(),
  deleteNetworkToolRun: vi.fn(),
  clearNetworkToolHistory: vi.fn(() => Promise.resolve()),
  clearHttpMonitorHistory: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/networkHistoryApi", () => networkApi);

const projected = vi.hoisted(() => ({ view: {} as Record<string, unknown> }));
vi.mock("@/store/useProjectedSettings", () => ({ useProjectedSettings: () => projected.view }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), fireAndForget: vi.fn() }));

// The real backup dialog needs the whole backup stack; "Back up first" only has
// to open it.
vi.mock("./BackupExportDialog", () => ({
  BackupExportDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="backup-export-dialog-stub" /> : null,
}));

import { useAppStore } from "@/store/appStore";
import { useNetworkToolHistoryStore } from "@/store/networkToolHistoryStore";
import { StoredDataSettings } from "./StoredDataSettings";
import { CLEAR_ACTION_LABELS } from "./clearActionLabels";
import { emit } from "@tauri-apps/api/event";
import { DEFAULT_LAYOUT, LAYOUT_PRESETS } from "@/types/connection";
import { getOverrides, setOverrides } from "@/services/keybindings";
import { SETTINGS_RESET_EVENT } from "@/store/settingsResetLive";

let container: HTMLDivElement;
let root: Root;

const clearSessionHistory = vi.fn((): Promise<void> => Promise.resolve());
const clearSkippedUpdateVersion = vi.fn((): Promise<void> => Promise.resolve());

const baseSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

function q(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string): Promise<void> {
  const el = q(testId);
  if (!el) throw new Error(`missing ${testId}`);
  await act(async () => {
    (el as HTMLButtonElement).click();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

function dialogText(testIdBase: string): string {
  return q(`${testIdBase}-confirm`)?.closest('[role="alertdialog"]')?.textContent ?? "";
}

async function render(
  settings: AppSettings = baseSettings,
  visibleFields?: Set<string>
): Promise<ReturnType<typeof vi.fn>> {
  const onChange = vi.fn();
  await act(async () => {
    root.render(
      <StoredDataSettings settings={settings} onChange={onChange} visibleFields={visibleFields} />
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return onChange;
}

function applied(onChange: ReturnType<typeof vi.fn>, prev: AppSettings): AppSettings {
  const calls = onChange.mock.calls;
  const update = calls[calls.length - 1][0] as SettingsUpdate;
  return typeof update === "function" ? update(prev) : update;
}

describe("StoredDataSettings (#6814)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    projected.view = {};
    api.sshTrustList.mockResolvedValue([
      { host: "prod:22", fingerprints: ["SHA256:a"] },
      { host: "build:22", fingerprints: ["SHA256:b", "SHA256:c"] },
    ]);
    api.rdpTrustList.mockResolvedValue([{ host: "win:3389", fingerprints: ["x"] }]);
    api.countSavedCredentials.mockResolvedValue(5);
    api.countAllSavedCredentials.mockResolvedValue(5);
    useAppStore.setState({
      sessionHistory: [
        { dedupKey: "a", pinned: true },
        { dedupKey: "b", pinned: false },
        { dedupKey: "c", pinned: false },
      ] as never,
      clearSessionHistory,
      clearSkippedUpdateVersion,
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    useNetworkToolHistoryStore.setState({
      runs: [
        { id: "1", tool: "ping" },
        { id: "2", tool: "dns-lookup" },
      ] as never,
      loaded: true,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists each kind of stored data with its count", async () => {
    await render({
      ...baseSettings,
      workspaceImportAllowlist: ["k1", "k2"],
      updates: { skippedVersion: "1.4.0" } as never,
    });
    expect(q("stored-data-session-history-hint")?.textContent).toBe(
      "3 recorded sessions, 1 pinned."
    );
    expect(q("stored-data-network-history-hint")?.textContent).toContain("2 recorded runs");
    expect(q("stored-data-ssh-host-keys-hint")?.textContent).toBe("Remembered for 2 hosts.");
    expect(q("stored-data-imported-confirmations-hint")?.textContent).toContain("2 imported items");
    expect(q("stored-data-passwords-hint")?.textContent).toBe(
      "5 passwords and passphrases in termiHub's vault (Master password)."
    );
    expect(q("stored-data-skipped-update-hint")?.textContent).toBe("Version 1.4.0 is skipped.");
    expect(q("stored-data-reset-settings")).not.toBeNull();
    // RDP is gated off with the other graphical types (#5365).
    expect(q("stored-data-rdp-certificates")).toBeNull();
  });

  it("clears session history only after the shared confirm", async () => {
    await render();
    await click("stored-data-session-history");
    expect(dialogText("clear-session-history")).toContain(
      "Remove all 3 recorded sessions, including 1 pinned?"
    );
    await click("clear-session-history-cancel");
    expect(clearSessionHistory).not.toHaveBeenCalled();

    await click("stored-data-session-history");
    await click("clear-session-history-confirm");
    expect(clearSessionHistory).toHaveBeenCalledTimes(1);
    expect(q("stored-data-session-history-status")?.textContent).toBe("Session history cleared");
  });

  it("clears network tool history and monitor checks after the shared confirm", async () => {
    await render();
    await click("stored-data-network-history");
    expect(dialogText("stored-data-network-history-confirm")).toContain(
      "Remove all 2 recorded network tool runs and the check history of every HTTP monitor?"
    );
    await click("stored-data-network-history-confirm-cancel");
    expect(networkApi.clearNetworkToolHistory).not.toHaveBeenCalled();

    await click("stored-data-network-history");
    await click("stored-data-network-history-confirm-confirm");
    expect(networkApi.clearNetworkToolHistory).toHaveBeenCalledTimes(1);
    expect(networkApi.clearHttpMonitorHistory).toHaveBeenCalledTimes(1);
  });

  it("forgets every remembered SSH host after a confirm naming the count", async () => {
    await render();
    await click("stored-data-ssh-host-keys");
    expect(dialogText("stored-data-ssh-host-keys-confirm")).toContain(
      "Forget the host keys of 2 hosts?"
    );
    await click("stored-data-ssh-host-keys-confirm-cancel");
    expect(api.sshTrustForget).not.toHaveBeenCalled();

    await click("stored-data-ssh-host-keys");
    await click("stored-data-ssh-host-keys-confirm-confirm");
    expect(api.sshTrustForget).toHaveBeenCalledWith("prod:22");
    expect(api.sshTrustForget).toHaveBeenCalledWith("build:22");
    expect(q("stored-data-ssh-host-keys-status")?.textContent).toBe(
      "Forgot all remembered host keys"
    );
  });

  it("shows RDP certificates with experimental features on", async () => {
    projected.view = { experimentalFeaturesEnabled: true };
    await render();
    expect(q("stored-data-rdp-certificates-hint")?.textContent).toBe("Remembered for 1 host.");
    await click("stored-data-rdp-certificates");
    await click("stored-data-rdp-certificates-confirm-confirm");
    expect(api.rdpTrustForget).toHaveBeenCalledWith("win:3389");
  });

  it("revokes every imported workspace confirmation after a confirm", async () => {
    const settings = { ...baseSettings, workspaceImportAllowlist: ["k1", "k2"] };
    const onChange = await render(settings);
    await click("stored-data-imported-confirmations");
    expect(dialogText("stored-data-imported-confirmations-confirm")).toContain(
      "All 2 confirmed imported items"
    );
    await click("stored-data-imported-confirmations-confirm-cancel");
    expect(onChange).not.toHaveBeenCalled();

    await click("stored-data-imported-confirmations");
    await click("stored-data-imported-confirmations-confirm-confirm");
    expect(applied(onChange, settings).workspaceImportAllowlist).toEqual([]);
  });

  describe("saved passwords", () => {
    it("deletes them through the credential store after a confirm", async () => {
      await render();
      await click("stored-data-passwords");
      expect(dialogText("stored-data-passwords-confirm")).toContain(
        "Delete all 5 saved passwords and passphrases"
      );
      await click("stored-data-passwords-confirm-cancel");
      expect(api.deleteAllSavedCredentials).not.toHaveBeenCalled();

      await click("stored-data-passwords");
      await click("stored-data-passwords-confirm-confirm");
      expect(api.deleteAllSavedCredentials).toHaveBeenCalledTimes(1);
      expect(q("stored-data-passwords-status")?.textContent).toBe("Deleted all saved passwords");
      // The row's count is read again afterwards.
      expect(api.countSavedCredentials).toHaveBeenCalledTimes(2);
    });

    describe("on the OS Keychain (#6820)", () => {
      beforeEach(() => {
        useAppStore.setState({
          credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
        });
      });

      it("counts every saved password only once the user asks to delete", async () => {
        // The key index lists 1; 4 more predate it.
        api.countSavedCredentials.mockResolvedValue(1);
        api.countAllSavedCredentials.mockResolvedValue(5);
        await render();
        expect(q("stored-data-passwords-hint")?.textContent).toBe(
          "Kept in the Secret Service keyring."
        );
        expect(api.countAllSavedCredentials).not.toHaveBeenCalled();

        await click("stored-data-passwords");
        expect(api.countAllSavedCredentials).toHaveBeenCalledTimes(1);
        expect(dialogText("stored-data-passwords-confirm")).toContain(
          "Delete all 5 saved passwords and passphrases from the Secret Service keyring?"
        );
      });

      it("stays available when the key index lists nothing", async () => {
        api.countSavedCredentials.mockResolvedValue(0);
        api.countAllSavedCredentials.mockResolvedValue(2);
        await render();
        expect((q("stored-data-passwords") as HTMLButtonElement).disabled).toBe(false);
        await click("stored-data-passwords");
        await click("stored-data-passwords-confirm-confirm");
        expect(api.deleteAllSavedCredentials).toHaveBeenCalledTimes(1);
      });

      it("says so and cannot confirm when nothing is found", async () => {
        api.countSavedCredentials.mockResolvedValue(0);
        api.countAllSavedCredentials.mockResolvedValue(0);
        await render();
        await click("stored-data-passwords");
        expect(dialogText("stored-data-passwords-confirm")).toContain(
          "No saved passwords or passphrases were found in the Secret Service keyring."
        );
        expect((q("stored-data-passwords-confirm-confirm") as HTMLButtonElement).disabled).toBe(
          true
        );
      });
    });

    it("shows a failure in place", async () => {
      api.deleteAllSavedCredentials.mockRejectedValueOnce(new Error("store locked"));
      await render();
      await click("stored-data-passwords");
      await click("stored-data-passwords-confirm-confirm");
      const status = q("stored-data-passwords-status")!;
      expect(status.getAttribute("data-kind")).toBe("error");
      expect(status.textContent).toContain("store locked");
    });

    it("is unavailable while the store is locked, without reading it", async () => {
      useAppStore.setState({
        credentialStoreStatus: { mode: "master_password", status: "locked" },
      });
      await render();
      expect((q("stored-data-passwords") as HTMLButtonElement).disabled).toBe(true);
      expect(api.countSavedCredentials).not.toHaveBeenCalled();
    });

    it("is unavailable when passwords are not saved", async () => {
      useAppStore.setState({ credentialStoreStatus: { mode: "none", status: "unavailable" } });
      await render();
      expect((q("stored-data-passwords") as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it("clears the skipped update after a confirm", async () => {
    await render({ ...baseSettings, updates: { skippedVersion: "1.4.0" } as never });
    await click("stored-data-skipped-update");
    expect(dialogText("stored-data-skipped-update-confirm")).toContain("version 1.4.0 again");
    await click("stored-data-skipped-update-confirm-cancel");
    expect(clearSkippedUpdateVersion).not.toHaveBeenCalled();

    await click("stored-data-skipped-update");
    await click("stored-data-skipped-update-confirm-confirm");
    expect(clearSkippedUpdateVersion).toHaveBeenCalledTimes(1);
  });

  it("disables actions with nothing to remove", async () => {
    useAppStore.setState({ sessionHistory: [] });
    api.sshTrustList.mockResolvedValue([]);
    await render();
    for (const id of [
      "stored-data-session-history",
      "stored-data-ssh-host-keys",
      "stored-data-imported-confirmations",
      "stored-data-skipped-update",
    ]) {
      expect((q(id) as HTMLButtonElement).disabled, id).toBe(true);
    }
  });

  it("labels each action like the page that owns it (#8405)", async () => {
    await render();
    expect(q("stored-data-session-history")?.textContent).toBe(CLEAR_ACTION_LABELS.sessionHistory);
    expect(q("stored-data-network-history")?.textContent).toBe(
      CLEAR_ACTION_LABELS.networkToolHistory
    );
    expect(q("stored-data-ssh-host-keys")?.textContent).toBe(CLEAR_ACTION_LABELS.sshHostKeys);
    expect(q("stored-data-imported-confirmations")?.textContent).toBe(
      CLEAR_ACTION_LABELS.importedConfirmations
    );
    expect(q("stored-data-skipped-update")?.textContent).toBe(CLEAR_ACTION_LABELS.skippedUpdate);
    // Every removal draws the shared clear glyph; Reset is not a removal.
    expect(q("stored-data-session-history")?.querySelector("svg")).not.toBeNull();
    expect(q("stored-data-reset-settings")?.querySelector("svg")).toBeNull();
  });

  describe("reset all settings", () => {
    const settings: AppSettings = {
      ...baseSettings,
      theme: "light",
      fontSize: 20,
      credentialStorageMode: "os_keychain",
      externalConnectionFiles: [{ path: "/c.json" } as never],
    };

    it("resets to defaults after a confirm that says what stays", async () => {
      const onChange = await render(settings);
      await click("stored-data-reset-settings");
      expect(dialogText("stored-data-reset-settings-confirm")).toContain(
        "Connections, saved passwords, automations"
      );
      await click("stored-data-reset-settings-confirm-cancel");
      expect(onChange).not.toHaveBeenCalled();

      await click("stored-data-reset-settings");
      await click("stored-data-reset-settings-confirm-confirm");
      const reset = applied(onChange, settings);
      expect(reset.theme).toBeUndefined();
      expect(reset.fontSize).toBeUndefined();
      expect(reset.credentialStorageMode).toBe("os_keychain");
      expect(reset.externalConnectionFiles).toEqual(settings.externalConnectionFiles);
      expect(q("stored-data-reset-settings-status")?.textContent).toBe(
        "All settings reset to defaults"
      );
    });

    it("resets shortcuts and layout live and tells the other windows (#7138)", async () => {
      setOverrides([{ action: "open-settings", key: "Ctrl+Alt+J" }]);
      useAppStore.setState({ layoutConfig: LAYOUT_PRESETS["zen"] });
      await render(settings);
      await click("stored-data-reset-settings");
      expect(getOverrides()).not.toEqual([]);

      await click("stored-data-reset-settings-confirm-confirm");

      expect(getOverrides()).toEqual([]);
      expect(useAppStore.getState().layoutConfig).toEqual(DEFAULT_LAYOUT);
      expect(emit).toHaveBeenCalledWith(SETTINGS_RESET_EVENT);
    });

    it("offers Back up first, which opens the backup dialog without resetting", async () => {
      const onChange = await render(settings);
      await click("stored-data-reset-settings");
      await click("stored-data-reset-settings-confirm-alternate");
      expect(q("stored-data-reset-settings-confirm-confirm")).toBeNull();
      expect(q("backup-export-dialog-stub")).not.toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  it("shows only the matched part in search", async () => {
    await render(baseSettings, new Set(["resetAllSettings"]));
    expect(q("stored-data-settings")).toBeNull();
    expect(q("stored-data-reset-settings")).not.toBeNull();
  });
});
