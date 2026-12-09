import { describe, it, expect } from "vitest";
import type { SettingsField } from "@/types/schema";
import {
  CREDENTIAL_STORAGE_CHOICES,
  CREDENTIAL_STORAGE_CHOOSE_TEXT,
  CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL,
  CREDENTIAL_STORAGE_OFF_TEXT,
  credentialStorageOffText,
  credentialStorageParagraph,
  modeAwareSaveHelpText,
  SAVE_OFF_REMOVES_TEXT,
  withModeAwareSaveHelp,
} from "./credentialStorageCopy";

const BASE = "When enabled, termiHub saves your credentials.";

describe("credentialStorageCopy (#5186)", () => {
  it("tells a None-mode user storage is off and where to enable it", () => {
    const help = modeAwareSaveHelpText(BASE, "none")!;
    expect(help.startsWith(CREDENTIAL_STORAGE_OFF_TEXT)).toBe(true);
    expect(help).toContain("Settings ▸ Passwords");
    expect(help).toContain(BASE);
    expect(help).not.toMatch(/master password/i);
  });

  it("names the OS keychain and never a master password in OS Keychain mode", () => {
    const help = modeAwareSaveHelpText(BASE, "os_keychain")!;
    expect(help.startsWith(BASE)).toBe(true);
    expect(help).toContain("macOS Keychain");
    expect(help).toContain("Windows Credential Manager");
    expect(help).toContain("Linux Secret Service");
    expect(help).not.toMatch(/master password/i);
  });

  it("keeps the master-password vault explanation in Master Password mode", () => {
    const help = modeAwareSaveHelpText(BASE, "master_password")!;
    expect(help.startsWith(BASE)).toBe(true);
    expect(help).toContain("protected by your master password using AES-256-GCM");
    expect(help).toContain("once per session");
  });

  it("says that turning the toggle off removes the saved secret when a store is in use (#6963)", () => {
    expect(modeAwareSaveHelpText(BASE, "os_keychain")).toContain(SAVE_OFF_REMOVES_TEXT);
    expect(modeAwareSaveHelpText(BASE, "master_password")).toContain(SAVE_OFF_REMOVES_TEXT);
    expect(modeAwareSaveHelpText(BASE, "none")).not.toContain(SAVE_OFF_REMOVES_TEXT);
    expect(modeAwareSaveHelpText(BASE, undefined, true)).not.toContain(SAVE_OFF_REMOVES_TEXT);
  });

  it("leaves the help untouched while the mode is unknown", () => {
    expect(credentialStorageParagraph(undefined)).toBeNull();
    expect(modeAwareSaveHelpText(BASE, undefined)).toBe(BASE);
    expect(modeAwareSaveHelpText(undefined, undefined)).toBeUndefined();
  });

  it("gives a field without help text just the mode paragraph", () => {
    expect(modeAwareSaveHelpText(undefined, "none")).toBe(CREDENTIAL_STORAGE_OFF_TEXT);
  });

  it("only rewrites the savePassword field", () => {
    const other: SettingsField = {
      key: "host",
      label: "Host",
      fieldType: { type: "text" },
      required: false,
      helpText: BASE,
    } as SettingsField;
    expect(withModeAwareSaveHelp(other, "none")).toBe(other);
    const save = { ...other, key: "savePassword" } as SettingsField;
    const out = withModeAwareSaveHelp(save, "none");
    expect(out).not.toBe(save);
    expect(out.helpText).toContain("Credential storage is off");
    expect(save.helpText).toBe(BASE);
  });
});

describe("first-use storage chooser copy (#5187)", () => {
  it("says the first save asks, instead of storage being off, before any choice", () => {
    const help = modeAwareSaveHelpText(BASE, "none", true)!;
    expect(help.startsWith(CREDENTIAL_STORAGE_CHOOSE_TEXT)).toBe(true);
    expect(help).not.toContain(CREDENTIAL_STORAGE_OFF_TEXT);
    expect(help).toContain(BASE);
  });

  it("lists the OS keychain first, recommended, with sentence-case explanations", () => {
    expect(CREDENTIAL_STORAGE_CHOICES.map((c) => c.mode)).toEqual([
      "os_keychain",
      "master_password",
      "none",
    ]);
    expect(CREDENTIAL_STORAGE_CHOICES[0].badge).toBe("Recommended");
    for (const choice of CREDENTIAL_STORAGE_CHOICES) {
      expect(choice.description[0]).toBe(choice.description[0].toUpperCase());
      expect(choice.description.endsWith(".")).toBe(true);
    }
  });
});

describe("storage-off copy in Settings ▸ Passwords (#5685)", () => {
  it("names the storing options by their exact card labels, in chooser order", () => {
    expect(credentialStorageOffText("use shared credentials")).toBe(
      "Passwords aren't saved — choose OS Keychain or Master password above to use shared credentials."
    );
    const labels = CREDENTIAL_STORAGE_CHOICES.filter((c) => c.mode !== "none").map((c) => c.label);
    const text = credentialStorageOffText("x");
    for (const label of labels) expect(text).toContain(label);
    expect(text).not.toContain("Master Password");
  });

  it("uses one casing for OS Keychain in the editor help text", () => {
    expect(CREDENTIAL_STORAGE_CHOOSE_TEXT).toContain("OS Keychain");
    expect(CREDENTIAL_STORAGE_CHOOSE_TEXT).not.toContain("OS keychain");
  });
});

describe("per-connection dismiss vs the app-wide option (#6695)", () => {
  it("cannot be read as the 'Don't save passwords' storage option", () => {
    const appWide = CREDENTIAL_STORAGE_CHOICES.find((c) => c.mode === "none")?.label ?? "";
    const words = (s: string) => new Set(s.toLowerCase().split(/\s+/));
    const shared = [...words(CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL)].filter((w) =>
      words(appWide).has(w)
    );
    // The two used to differ by one word ("Don't save this password").
    expect(shared).toEqual([]);
    expect(CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL).toBe("Not for this connection");
  });
});
