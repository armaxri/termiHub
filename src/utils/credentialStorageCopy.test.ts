import { afterEach, describe, it, expect, vi } from "vitest";
import type { SettingsField } from "@/types/schema";
import {
  credentialStorageChoices,
  credentialStorageChooseText,
  credentialStorageChosenText,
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

  it("names this platform's store and never a master password in OS keychain mode", () => {
    // jsdom's user agent is neither Windows nor a Mac: Linux.
    const help = modeAwareSaveHelpText(BASE, "os_keychain")!;
    expect(help.startsWith(BASE)).toBe(true);
    expect(help).toContain("the Secret Service keyring");
    expect(help).not.toMatch(/keychain|Windows/i);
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
    expect(help.startsWith(credentialStorageChooseText())).toBe(true);
    expect(help).not.toContain(CREDENTIAL_STORAGE_OFF_TEXT);
    expect(help).toContain(BASE);
  });

  it("lists the OS keychain first, recommended, with sentence-case explanations", () => {
    expect(credentialStorageChoices().map((c) => c.mode)).toEqual([
      "os_keychain",
      "master_password",
      "none",
    ]);
    expect(credentialStorageChoices()[0].badge).toBe("Recommended");
    for (const choice of credentialStorageChoices()) {
      expect(choice.description[0]).toBe(choice.description[0].toUpperCase());
      expect(choice.description.endsWith(".")).toBe(true);
    }
  });
});

describe("storage-off copy in Settings ▸ Passwords (#5685)", () => {
  it("names the storing options by their exact card labels, in chooser order", () => {
    expect(credentialStorageOffText("use shared credentials")).toBe(
      "Passwords aren't saved — choose Secret Service keyring or Master password above to use shared credentials."
    );
    const labels = credentialStorageChoices()
      .filter((c) => c.mode !== "none")
      .map((c) => c.label);
    const text = credentialStorageOffText("x");
    for (const label of labels) expect(text).toContain(label);
    expect(text).not.toContain("Master Password");
  });

  it("recommends this platform's store by name in the editor help text", () => {
    expect(credentialStorageChooseText("macos")).toContain("the macOS Keychain is recommended");
    expect(credentialStorageChooseText("windows")).toContain(
      "Windows Credential Manager is recommended"
    );
    expect(credentialStorageChooseText("linux")).toContain(
      "the Secret Service keyring is recommended"
    );
  });
});

describe("per-connection dismiss vs the app-wide option (#6695)", () => {
  it("cannot be read as the 'Don't save passwords' storage option", () => {
    const appWide = credentialStorageChoices().find((c) => c.mode === "none")?.label ?? "";
    const words = (s: string) => new Set(s.toLowerCase().split(/\s+/));
    const shared = [...words(CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL)].filter((w) =>
      words(appWide).has(w)
    );
    // The two used to differ by one word ("Don't save this password").
    expect(shared).toEqual([]);
    expect(CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL).toBe("Not for this connection");
  });
});

describe("the system store named per platform (#7183)", () => {
  const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

  afterEach(() => vi.restoreAllMocks());

  it("labels the card macOS Keychain on a Mac, promising login unlocking", () => {
    const [store] = credentialStorageChoices("macos");
    expect(store.label).toBe("macOS Keychain");
    expect(store.description).toContain("unlocked with your login");
  });

  it("labels the card Windows Credential Manager on Windows, never a Keychain", () => {
    const [store] = credentialStorageChoices("windows");
    expect(store.label).toBe("Windows Credential Manager");
    expect(`${store.label} ${store.description}`).not.toMatch(/keychain/i);
  });

  it("labels the card Secret Service keyring on Linux, with no login promise", () => {
    const [store] = credentialStorageChoices("linux");
    expect(store.label).toBe("Secret Service keyring");
    expect(store.description).not.toMatch(/login/);
    expect(store.description).toContain("its own password");
  });

  it("follows the running platform's user agent", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WIN_UA);
    expect(credentialStorageChoices()[0].label).toBe("Windows Credential Manager");
    expect(credentialStorageChosenText("os_keychain")).toBe(
      "Passwords will be stored in Windows Credential Manager."
    );
    expect(modeAwareSaveHelpText(BASE, "os_keychain")).toContain("Windows Credential Manager");
    expect(credentialStorageOffText("x")).toContain("choose Windows Credential Manager or");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
    expect(credentialStorageChosenText("os_keychain")).toBe(
      "Passwords will be stored in the macOS Keychain."
    );
  });
});
