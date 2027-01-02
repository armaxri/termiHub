import { describe, expect, it } from "vitest";
import type { AppSettings } from "@/types/connection";
import { SETTINGS_REGISTRY } from "./settingsRegistry";
import {
  changedSettingIds,
  isSettingAtDefault,
  registeredDefaultState,
  SETTING_DEFAULT_RULES,
  SETTINGS_WITHOUT_DEFAULT,
  type SettingDefaultContext,
} from "./settingDefaultRules";

/** Settings as a fresh install stores them: only the required keys. */
const FRESH: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
} as AppSettings;

const MAC: SettingDefaultContext = { platform: "macos" };
const LINUX: SettingDefaultContext = { platform: "linux" };
const WINDOWS: SettingDefaultContext = { platform: "windows" };

describe("settingDefaultRules (#7920)", () => {
  it("has no entry for the retired Open saved file in tab setting (#10114)", () => {
    expect(SETTINGS_REGISTRY.some((s) => s.id === "askOpenSavedFileInTab")).toBe(false);
    expect(Object.keys(SETTING_DEFAULT_RULES)).not.toContain("askOpenSavedFileInTab");
    expect(SETTINGS_WITHOUT_DEFAULT).not.toContain("askOpenSavedFileInTab");
    // A settings file that still holds the old key counts as all defaults.
    const stored = { ...FRESH, askOpenSavedFileInTab: false } as AppSettings;
    expect(changedSettingIds(stored, MAC)).toEqual(changedSettingIds(FRESH, MAC));
  });

  it("classifies every registry entry: a default rule or explicitly none", () => {
    const withRule = new Set(Object.keys(SETTING_DEFAULT_RULES));
    const without = new Set(SETTINGS_WITHOUT_DEFAULT);
    for (const { id } of SETTINGS_REGISTRY) {
      expect(withRule.has(id) || without.has(id), `${id} is unclassified`).toBe(true);
      expect(withRule.has(id) && without.has(id), `${id} is in both lists`).toBe(false);
    }
  });

  it("names only real registry ids", () => {
    const ids = new Set(SETTINGS_REGISTRY.map((s) => s.id));
    for (const id of [...Object.keys(SETTING_DEFAULT_RULES), ...SETTINGS_WITHOUT_DEFAULT]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it("finds nothing changed on a fresh install, on every platform", () => {
    for (const ctx of [MAC, LINUX, WINDOWS]) {
      expect([...changedSettingIds(FRESH, ctx)], ctx.platform).toEqual([]);
    }
  });

  it("finds one changed switch, and nothing once it is reset", () => {
    const changed = { ...FRESH, cursorBlink: false };
    // Accessibility shows the same setting, so both of its entries change.
    expect([...changedSettingIds(changed, MAC)].sort()).toEqual(["a11yCursorBlink", "cursorBlink"]);
    expect([...changedSettingIds({ ...changed, cursorBlink: undefined }, MAC)]).toEqual([]);
  });

  it("treats a stored value equal to the default as the default", () => {
    expect(isSettingAtDefault("fontSize", { ...FRESH, fontSize: 14 }, MAC)).toBe(true);
    expect(isSettingAtDefault("fontSize", { ...FRESH, fontSize: 16 }, MAC)).toBe(false);
  });

  it("counts a stored choice as changed where only unset is the default", () => {
    expect(isSettingAtDefault("reduceMotion", { ...FRESH, reduceMotion: "system" }, MAC)).toBe(
      false
    );
  });

  it("follows the platform default for copy-on-select and the X server", () => {
    const on = { ...FRESH, copyOnSelect: true };
    expect(isSettingAtDefault("copyOnSelect", on, LINUX)).toBe(true);
    expect(isSettingAtDefault("copyOnSelect", on, MAC)).toBe(false);
    const provide = { ...FRESH, provideXServerAutomatically: true };
    expect(isSettingAtDefault("provideXServerAutomatically", provide, WINDOWS)).toBe(true);
    expect(isSettingAtDefault("provideXServerAutomatically", provide, LINUX)).toBe(false);
  });

  it("compares status bar metrics as a set", () => {
    expect(
      isSettingAtDefault(
        "statusBarMetrics",
        { ...FRESH, statusBarMetrics: ["network", "disk", "memory", "cpu"] },
        MAC
      )
    ).toBe(true);
    expect(
      isSettingAtDefault("statusBarMetrics", { ...FRESH, statusBarMetrics: ["cpu"] }, MAC)
    ).toBe(false);
  });

  it("reads the legacy restore boolean as the restore mode resolves it (#8103)", () => {
    // `true` resolves to the default "ask", and the backend writes it on every
    // save: a reset that a later save echoes back must stay at its default.
    expect(
      isSettingAtDefault(
        "restoreLastSessionOnStartup",
        { ...FRESH, restoreLastSessionOnStartup: true },
        MAC
      )
    ).toBe(true);
    // `false` resolves to "never": changed.
    expect(
      isSettingAtDefault(
        "restoreLastSessionOnStartup",
        { ...FRESH, restoreLastSessionOnStartup: false },
        MAC
      )
    ).toBe(false);
    expect(
      isSettingAtDefault(
        "restoreLastSessionOnStartup",
        { ...FRESH, restoreLastSessionMode: "never", restoreLastSessionOnStartup: true },
        MAC
      )
    ).toBe(false);
    expect(
      isSettingAtDefault(
        "restoreLastSessionOnStartup",
        { ...FRESH, restoreLastSessionMode: "ask", restoreLastSessionOnStartup: true },
        MAC
      )
    ).toBe(true);
  });

  it("names a boolean default on/off and a select default by its option label", () => {
    const reset = () => {};
    expect(registeredDefaultState("cursorBlink", FRESH, reset, { ctx: MAC }).defaultText).toBe(
      "on"
    );
    const options = [
      { value: "block", label: "Block" },
      { value: "bar", label: "Bar" },
    ];
    const state = registeredDefaultState("cursorStyle", { ...FRESH, cursorStyle: "bar" }, reset, {
      options,
      ctx: MAC,
    });
    expect(state).toMatchObject({ isDefault: false, defaultText: "Block", onReset: reset });
  });

  it("reads the file-manager integration's fallback and new-window defaults (#7925)", () => {
    const si = (patch: Partial<NonNullable<AppSettings["shellIntegration"]>>) => ({
      ...FRESH,
      shellIntegration: {
        entries: [],
        fallback: "picker" as const,
        openInNewWindow: false,
        registered: false,
        linuxFileManagers: { nautilus: false, kde: false, thunar: false },
        firstLaunchBannerDismissed: false,
        ...patch,
      },
    });
    expect(isSettingAtDefault("shellIntegrationFallback", si({}), MAC)).toBe(true);
    expect(
      isSettingAtDefault("shellIntegrationFallback", si({ fallback: "systemDefaultShell" }), MAC)
    ).toBe(false);
    expect(isSettingAtDefault("shellIntegrationNewWindow", si({}), MAC)).toBe(true);
    expect(
      isSettingAtDefault("shellIntegrationNewWindow", si({ openInNewWindow: true }), MAC)
    ).toBe(false);
  });

  it("reads the keyboard switches and the macOS-only command key (#7925)", () => {
    expect(isSettingAtDefault("terminalKeyPassthrough", FRESH, MAC)).toBe(true);
    expect(
      isSettingAtDefault("terminalKeyPassthrough", { ...FRESH, terminalKeyPassthrough: false }, MAC)
    ).toBe(false);
    expect(
      isSettingAtDefault(
        "editorShortcutDelegation",
        { ...FRESH, editorShortcutDelegation: false },
        MAC
      )
    ).toBe(false);
    const meta = { ...FRESH, remoteDesktopCommandKey: "meta" as const };
    expect(isSettingAtDefault("remoteDesktopCommandKey", meta, MAC)).toBe(false);
    // The select only shows on macOS, so elsewhere it is never listed as changed.
    expect(isSettingAtDefault("remoteDesktopCommandKey", meta, LINUX)).toBe(true);
  });

  it("follows stop-when-idle only while termiHub provides the X server (#7925)", () => {
    const off = { ...FRESH, stopXServerWhenIdle: false };
    // Not provided on Linux by default: the switch shows off with no marker.
    expect(isSettingAtDefault("stopXServerWhenIdle", off, LINUX)).toBe(true);
    expect(isSettingAtDefault("stopXServerWhenIdle", off, WINDOWS)).toBe(false);
  });

  it("names the default shell by the text the page passes (#7925)", () => {
    const state = registeredDefaultState("defaultShell", FRESH, () => {}, {
      defaultText: "zsh",
      ctx: MAC,
    });
    expect(state).toMatchObject({ isDefault: true, defaultText: "zsh" });
  });

  it("reads the security switches and the auto-lock timeout (#8402)", () => {
    expect(isSettingAtDefault("workflowLocalProcess", FRESH, MAC)).toBe(true);
    expect(
      isSettingAtDefault(
        "workflowLocalProcess",
        { ...FRESH, workflowLocalProcessEnabled: true },
        MAC
      )
    ).toBe(false);
    expect(
      isSettingAtDefault("frontendPluginsEnabled", { ...FRESH, frontendPluginsEnabled: true }, MAC)
    ).toBe(false);
    // The native switch is kept with the native-plugin trust, not in the settings.
    expect(isSettingAtDefault("nativePluginsEnabled", FRESH, MAC)).toBe(true);
    expect(
      isSettingAtDefault("nativePluginsEnabled", FRESH, { ...MAC, nativePluginsEnabled: true })
    ).toBe(false);
    const master = { ...FRESH, credentialStorageMode: "master_password" as const };
    expect(isSettingAtDefault("credentialAutoLockMinutes", master, MAC)).toBe(true);
    expect(
      isSettingAtDefault(
        "credentialAutoLockMinutes",
        { ...master, credentialAutoLockMinutes: 15 },
        MAC
      )
    ).toBe(true);
    expect(
      isSettingAtDefault(
        "credentialAutoLockMinutes",
        { ...master, credentialAutoLockMinutes: 0 },
        MAC
      )
    ).toBe(false);
    // The timeout only shows with the master password, so elsewhere it is unchanged.
    expect(
      isSettingAtDefault(
        "credentialAutoLockMinutes",
        { ...FRESH, credentialStorageMode: "os_keychain", credentialAutoLockMinutes: 0 },
        MAC
      )
    ).toBe(true);
  });

  it("lists the changed security switches as changed (#8402)", () => {
    const changed = changedSettingIds(
      {
        ...FRESH,
        workflowLocalProcessEnabled: true,
        frontendPluginsEnabled: true,
        credentialStorageMode: "master_password",
        credentialAutoLockMinutes: 60,
      },
      { ...MAC, nativePluginsEnabled: true }
    );
    expect([...changed].sort()).toEqual([
      "credentialAutoLockMinutes",
      "frontendPluginsEnabled",
      "nativePluginsEnabled",
      "workflowLocalProcess",
    ]);
  });
});
