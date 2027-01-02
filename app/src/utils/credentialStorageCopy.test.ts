import { afterEach, describe, it, expect, vi } from "vitest";
import type { SettingsField } from "@/types/schema";
import {
  credentialStorageChoices,
  credentialStorageChooseText,
  credentialStorageChosenText,
  CREDENTIAL_STORAGE_DISMISS_SAVE_LABEL,
  credentialStorageOffText,
  credentialStorageParagraph,
  autoLockDurationText,
  masterPasswordAskText,
  modeAwareSaveHelpText,
  PORTABLE_SYSTEM_STORE_NOTE,
  recommendedCredentialStorageMode,
  SAVE_OFF_REMOVES_TEXT,
  STORAGE_OFF_TEXT,
  storageOffPromptText,
  systemStoreUnreachableText,
  TURN_ON_SAVING_LABEL,
  withModeAwareSaveHelp,
} from "./credentialStorageCopy";

const BASE = "When enabled, termiHub saves your credentials.";

describe("credentialStorageCopy (#5186)", () => {
  it("tells a None-mode user passwords aren't saved, in the one storage-off sentence", () => {
    const help = modeAwareSaveHelpText(BASE, "none")!;
    expect(help.startsWith(STORAGE_OFF_TEXT)).toBe(true);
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

  it("keeps the master-password explanation in Master Password mode", () => {
    const help = modeAwareSaveHelpText(BASE, "master_password")!;
    expect(help.startsWith(BASE)).toBe(true);
    expect(help).toContain("encrypted with your master password (AES-256-GCM)");
    // The default auto-lock (#10128): never "once per session".
    expect(help).not.toContain("once per session");
    expect(help).toContain("again after 15 minutes without use");
  });

  it("follows the auto-lock setting in Master Password mode (#10128)", () => {
    expect(modeAwareSaveHelpText(BASE, "master_password", false, false, 60)).toContain(
      "again after 1 hour without use"
    );
    const off = modeAwareSaveHelpText(BASE, "master_password", false, false, 0)!;
    expect(off).toContain("when you start termiHub.");
    expect(off).not.toContain("again after");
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
    expect(modeAwareSaveHelpText(undefined, "none")).toBe(STORAGE_OFF_TEXT);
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
    expect(out.helpText).toContain(STORAGE_OFF_TEXT);
    expect(save.helpText).toBe(BASE);
  });
});

describe("one storage-off sentence and action (#8294)", () => {
  it("words the off state as the connect-time prompt does", () => {
    expect(STORAGE_OFF_TEXT).toBe("Passwords aren't saved.");
    expect(storageOffPromptText("password")).toBe(STORAGE_OFF_TEXT);
    expect(TURN_ON_SAVING_LABEL).toBe("Turn on saving…");
  });
});

describe("first-use storage chooser copy (#5187)", () => {
  it("says the first save asks, instead of storage being off, before any choice", () => {
    const help = modeAwareSaveHelpText(BASE, "none", true)!;
    expect(help.startsWith(credentialStorageChooseText())).toBe(true);
    expect(help).not.toContain(STORAGE_OFF_TEXT);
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

describe("an unreachable system store is never recommended (#9477)", () => {
  it("recommends Master password only when the system store is known unreachable", () => {
    expect(recommendedCredentialStorageMode(false, false)).toBe("master_password");
    expect(recommendedCredentialStorageMode(false, true)).toBe("os_keychain");
    // Unknown (macOS is not probed): keep the system store.
    expect(recommendedCredentialStorageMode(false, null)).toBe("os_keychain");
    expect(recommendedCredentialStorageMode(false, undefined)).toBe("os_keychain");
  });

  it("moves the badge and gives the system store the reason line, in the note slot", () => {
    const reachable = credentialStorageChoices("linux", false, true);
    const unreachable = credentialStorageChoices("linux", false, false);
    expect(unreachable.map((c) => c.mode)).toEqual(reachable.map((c) => c.mode));
    expect(unreachable.filter((c) => c.badge).map((c) => c.mode)).toEqual(["master_password"]);
    expect(unreachable.find((c) => c.mode === "os_keychain")?.note).toBe(
      systemStoreUnreachableText("linux")
    );
    expect(unreachable.filter((c) => c.note)).toHaveLength(1);
    expect(reachable.some((c) => c.note)).toBe(false);
  });

  it("puts the reason ahead of the portable caveat on a portable copy", () => {
    const choices = credentialStorageChoices("linux", true, false);
    expect(choices.find((c) => c.mode === "os_keychain")?.note).toBe(
      systemStoreUnreachableText("linux")
    );
  });

  it("names this platform's store, its next step and the way out", () => {
    const text = systemStoreUnreachableText("linux");
    expect(text).toContain("termiHub can't reach the Secret Service keyring on this computer.");
    expect(text).toContain("GNOME Keyring or KWallet");
    expect(text).toContain("Master password");
    expect(systemStoreUnreachableText("windows")).toContain("Windows Credential Manager");
  });
});

describe("portable copy recommends Master password (#7200)", () => {
  it("recommends the system store on an installed copy, Master password on a portable one", () => {
    expect(recommendedCredentialStorageMode()).toBe("os_keychain");
    expect(recommendedCredentialStorageMode(false)).toBe("os_keychain");
    expect(recommendedCredentialStorageMode(true)).toBe("master_password");
  });

  it("keeps the order, moves the badge and notes the system store stays behind", () => {
    const installed = credentialStorageChoices("macos");
    const portable = credentialStorageChoices("macos", true);
    expect(portable.map((c) => c.mode)).toEqual(installed.map((c) => c.mode));
    expect(portable.filter((c) => c.badge).map((c) => c.mode)).toEqual(["master_password"]);
    expect(installed.filter((c) => c.badge).map((c) => c.mode)).toEqual(["os_keychain"]);
    expect(portable.find((c) => c.mode === "os_keychain")?.note).toBe(PORTABLE_SYSTEM_STORE_NOTE);
    expect(installed.some((c) => c.note)).toBe(false);
    // Labels and descriptions stay the same; only the badge and the note change.
    expect(portable.map((c) => c.label)).toEqual(installed.map((c) => c.label));
  });

  it("the editor's first-save help recommends Master password on a portable copy", () => {
    const text = credentialStorageChooseText("windows", true);
    expect(text).toContain("Master password is recommended for a portable copy");
    expect(text).not.toContain("Credential Manager");
    expect(credentialStorageChooseText("windows")).toContain(
      "Windows Credential Manager is recommended"
    );
    expect(modeAwareSaveHelpText(BASE, "none", true, true)).toContain(
      "Master password is recommended for a portable copy"
    );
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

describe("master-password auto-lock copy (#10128)", () => {
  it("says the timeout in words", () => {
    expect(autoLockDurationText(1)).toBe("1 minute");
    expect(autoLockDurationText(15)).toBe("15 minutes");
    expect(autoLockDurationText(60)).toBe("1 hour");
    expect(autoLockDurationText(120)).toBe("2 hours");
    expect(autoLockDurationText(90)).toBe("90 minutes");
  });

  it("says when termiHub asks for the master password, naming the setting", () => {
    expect(masterPasswordAskText(15)).toBe(
      "termiHub asks for the master password when you start termiHub and again after " +
        "15 minutes without use (Settings ▸ Passwords ▸ Auto-lock timeout)."
    );
    expect(masterPasswordAskText(0)).toBe(
      "termiHub asks for the master password when you start termiHub."
    );
  });
});
