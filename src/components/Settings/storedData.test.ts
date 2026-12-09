/**
 * "Reset all settings to defaults" (#6814) drops every preference and keeps
 * the data and trust the user set up.
 */
import { describe, it, expect } from "vitest";
import type { AppSettings } from "@/types/connection";
import { countOf, KEPT_ON_RESET, resetSettingsToDefaults } from "./storedData";
import { RESET_SETTINGS_MESSAGE } from "./ResetSettingsRow";
import {
  deleteAllPasswordsMessage,
  noSavedPasswordsMessage,
  savedPasswordsHint,
} from "./savedPasswordsCopy";

const current: AppSettings = {
  version: "7",
  externalConnectionFiles: [{ path: "/work/conns.json", enabled: true } as never],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  theme: "light",
  fontSize: 18,
  keybindingOverrides: { "tab.close": "Ctrl+W" } as never,
  sessionHistoryLimit: 200,
  updates: { autoCheck: false, skippedVersion: "1.2.3" } as never,
  credentialStorageMode: "master_password",
  credentialStorageChosen: true,
  credentialAutoLockMinutes: 5,
  workflowLocalProcessEnabled: true,
  workflowLocalProcessAllowlist: ["/usr/bin/make"],
  workflowScriptSourceAllowlist: ["abc"],
  workspaceImportAllowlist: ["k1"],
  customThemes: [{ id: "mine" }] as never,
};

describe("resetSettingsToDefaults", () => {
  it("drops every preference", () => {
    const reset = resetSettingsToDefaults(current);
    expect(reset.theme).toBeUndefined();
    expect(reset.fontSize).toBeUndefined();
    expect(reset.keybindingOverrides).toBeUndefined();
    expect(reset.sessionHistoryLimit).toBeUndefined();
    expect(reset.updates).toBeUndefined();
    expect(reset.powerMonitoringEnabled).toBe(true);
    expect(reset.fileBrowserEnabled).toBe(true);
  });

  it("keeps connections, credentials, automations and confirmations", () => {
    const reset = resetSettingsToDefaults(current);
    expect(reset.version).toBe("7");
    expect(reset.externalConnectionFiles).toEqual(current.externalConnectionFiles);
    expect(reset.credentialStorageMode).toBe("master_password");
    expect(reset.credentialStorageChosen).toBe(true);
    expect(reset.credentialAutoLockMinutes).toBe(5);
    expect(reset.workflowLocalProcessEnabled).toBe(true);
    expect(reset.workflowLocalProcessAllowlist).toEqual(["/usr/bin/make"]);
    expect(reset.workflowScriptSourceAllowlist).toEqual(["abc"]);
    expect(reset.workspaceImportAllowlist).toEqual(["k1"]);
    expect(reset.customThemes).toEqual(current.customThemes);
  });

  it("carries over only the kept fields", () => {
    const reset = resetSettingsToDefaults(current);
    const allowed = new Set<string>([
      ...KEPT_ON_RESET,
      "powerMonitoringEnabled",
      "fileBrowserEnabled",
    ]);
    for (const key of Object.keys(reset)) expect(allowed.has(key), key).toBe(true);
  });

  it("says in the confirmation what stays", () => {
    for (const kept of ["Connections", "saved passwords", "automations"]) {
      expect(RESET_SETTINGS_MESSAGE).toContain(kept);
    }
  });
});

describe("saved passwords copy", () => {
  it("names the count and the store, and keeps the master password", () => {
    expect(deleteAllPasswordsMessage("master_password", 5)).toBe(
      "Delete all 5 saved passwords and passphrases from termiHub's vault (Master password)? Your connections " +
        "and the master password stay. You type each password again the next time you connect. " +
        "This cannot be undone."
    );
    expect(deleteAllPasswordsMessage("os_keychain", null)).toContain(
      "Delete every saved password and passphrase from the Secret Service keyring?"
    );
    expect(deleteAllPasswordsMessage("os_keychain", 1)).toContain(
      "1 saved password or passphrase from the Secret Service keyring?"
    );
  });

  it("says when the complete count found nothing", () => {
    expect(noSavedPasswordsMessage("os_keychain")).toBe(
      "No saved passwords or passphrases were found in the Secret Service keyring."
    );
  });

  it("explains why the action is unavailable", () => {
    expect(savedPasswordsHint(null, null)).toContain("doesn't save passwords");
    expect(savedPasswordsHint({ mode: "master_password", status: "locked" }, null)).toContain(
      "Unlock"
    );
    expect(savedPasswordsHint({ mode: "master_password", status: "unlocked" }, 3)).toBe(
      "3 passwords and passphrases in termiHub's vault (Master password)."
    );
    // The keychain's index count can miss older items (#6820): no number.
    expect(savedPasswordsHint({ mode: "os_keychain", status: "unlocked" }, 3)).toBe(
      "Kept in the Secret Service keyring."
    );
    expect(savedPasswordsHint({ mode: "os_keychain", status: "unlocked" }, 0)).toBe(
      "Kept in the Secret Service keyring."
    );
  });
});

describe("countOf", () => {
  it("uses the singular for one", () => {
    expect(countOf(1, "host")).toBe("1 host");
    expect(countOf(2, "host")).toBe("2 hosts");
  });
});
