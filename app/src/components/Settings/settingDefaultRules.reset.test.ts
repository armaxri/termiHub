import { describe, expect, it } from "vitest";
import type { AppSettings } from "@/types/connection";
import { applySettingsPatch } from "@/store/settingsPatch";
import {
  hasDocumentReset,
  resetSettingsTo,
  resetUndoPatch,
  SETTING_DEFAULT_RULES,
  type SettingDefaultContext,
} from "./settingDefaultRules";
import { withChangedFilter } from "./useSettingsChanges";
import { DEFAULT_HIGHLIGHTING_ENABLED } from "@/services/syntaxHighlightingConfig";

/** Settings as a fresh install stores them: only the required keys. */
const FRESH: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
} as AppSettings;

const MAC: SettingDefaultContext = { platform: "macos" };

/** Settings away from their defaults, for the rules with a document reset. */
const CHANGED: AppSettings = {
  ...FRESH,
  combineEmoji: true,
  scrollbackBuffer: 5000,
  fontFamily: "Menlo",
  remoteDesktopCommandKey: "meta",
  restoreLastSessionMode: "never",
  restoreLastSessionOnStartup: false,
  statusBarMetrics: [],
  provideXServerAutomatically: true,
  stopXServerWhenIdle: false,
  syntaxHighlighting: {
    enabled: !DEFAULT_HIGHLIGHTING_ENABLED,
    builtinRules: { url: false },
    customRules: [],
  } as unknown as AppSettings["syntaxHighlighting"],
};

describe("settingDefaultRules — page reset and Undo (#8912)", () => {
  it("puts every setting with a document reset back at its default", () => {
    for (const [id, rule] of Object.entries(SETTING_DEFAULT_RULES)) {
      if (!hasDocumentReset(id)) continue;
      const reset = resetSettingsTo([id], CHANGED);
      expect(rule.isDefault(reset, MAC), id).toBe(true);
    }
  });

  it("leaves resets that also go to the backend to their own button", () => {
    for (const id of [
      "fileLogLevel",
      "credentialAutoLockMinutes",
      "nativePluginsEnabled",
      "updateAutoCheck",
      "shellIntegrationFallback",
    ]) {
      expect(hasDocumentReset(id), id).toBe(false);
    }
  });

  it("resets only the master switch of syntax highlighting", () => {
    const reset = resetSettingsTo(["syntaxHighlighting"], CHANGED);
    expect(reset.syntaxHighlighting?.enabled).toBe(DEFAULT_HIGHLIGHTING_ENABLED);
    expect(reset.syntaxHighlighting?.builtinRules).toEqual({ url: false });
  });

  it("undoes a reset of several settings, and only their fields", () => {
    const ids = ["combineEmoji", "scrollbackBuffer", "restoreLastSessionOnStartup"];
    const reset = { ...resetSettingsTo(ids, CHANGED), fontSize: 18 };
    const undone = applySettingsPatch(reset, resetUndoPatch(ids, CHANGED));
    expect(undone.combineEmoji).toBe(true);
    expect(undone.scrollbackBuffer).toBe(5000);
    expect(undone.restoreLastSessionMode).toBe("never");
    expect(undone.restoreLastSessionOnStartup).toBe(false);
    // An edit made after the reset stays.
    expect(undone.fontSize).toBe(18);
  });

  it("turns the changed filter on and off in a query", () => {
    expect(withChangedFilter("", true)).toBe("changed");
    expect(withChangedFilter("font", true)).toBe("font changed");
    expect(withChangedFilter("modified font", false)).toBe("font");
    expect(withChangedFilter("changed", true)).toBe("changed");
  });
});
