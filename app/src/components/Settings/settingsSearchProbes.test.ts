import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  SETTINGS_REGISTRY,
  namesSetting,
  rankMatchingCategories,
  searchSettings,
  type SettingsCategory,
} from "./settingsRegistry";

/**
 * The 16 searches of the Settings usability review (round 2, #8451): each
 * opens on the page it names, and shows no page or row that is not about it.
 * "changed" lists the settings changed from their default; here Theme, Font
 * size and the auto-lock timeout.
 */
interface Probe {
  query: string;
  /** The page the results open on. */
  first: SettingsCategory;
  /** Pages that must not be among the results. */
  notPages?: SettingsCategory[];
  /** Registry rows that must not be among the results. */
  notRows?: string[];
  /** Registry rows that must be among the results. */
  rows?: string[];
}

const CHANGED = new Set(["theme", "fontSize", "credentialAutoLockMinutes"]);

const PROBES: Probe[] = [
  { query: "about", first: "updates", rows: ["aboutTermihub"] },
  {
    query: "advanced",
    first: "x-server",
    rows: ["portableMode"],
  },
  {
    query: "changed security",
    first: "security",
    rows: ["credentialAutoLockMinutes"],
    notPages: ["appearance"],
  },
  {
    query: "changed",
    first: "appearance",
    rows: ["theme", "fontSize", "credentialAutoLockMinutes"],
    notPages: ["backup", "keyboard", "plugins"],
  },
  {
    query: "clear",
    first: "backup",
    rows: ["storedDataSessionHistory", "storedDataNetworkHistory", "storedDataSkippedUpdate"],
    notRows: ["resetAllSettings", "storedData", "storedDataLocation", "backupRestore"],
  },
  {
    query: "data location",
    first: "backup",
    rows: ["storedDataLocation"],
    notRows: ["storedDataSessionHistory", "storedDataSavedPasswords", "backupRestore"],
  },
  {
    query: "font",
    first: "appearance",
    rows: ["fontFamily", "fontSize"],
    notPages: ["backup", "keyboard", "plugins"],
  },
  {
    query: "host key",
    first: "trusted-hosts",
    rows: ["sshTrustedHostKeys", "storedDataSshHostKeys"],
    notRows: ["backupRestore", "storedData", "storedDataSessionHistory"],
  },
  {
    query: "import",
    first: "import",
    notRows: ["storedDataLocation", "storedDataSessionHistory"],
  },
  { query: "license", first: "updates", rows: ["aboutTermihub"], notPages: ["plugins"] },
  {
    query: "password",
    first: "security",
    rows: ["storedDataSavedPasswords", "backupOlderPasswordExport"],
    notRows: [
      "storedData",
      "storedDataLocation",
      "storedDataSessionHistory",
      "storedDataNetworkHistory",
      "storedDataSkippedUpdate",
      "resetAllSettings",
      "backupRestore",
    ],
  },
  {
    query: "reset",
    first: "backup",
    rows: ["resetAllSettings"],
    notRows: ["backupRestore", "storedData"],
  },
  {
    query: "shortcut",
    first: "keyboard",
    rows: ["keybindings"],
    notPages: ["accessibility", "backup"],
  },
  {
    query: "theme",
    first: "appearance",
    rows: ["theme", "a11yTheme"],
    notRows: ["strongerTerminalContrast"],
  },
  {
    query: "update",
    first: "updates",
    rows: ["pluginUpdateCheckEnabled", "storedDataSkippedUpdate"],
    notPages: ["shell-integration"],
    notRows: [
      "pluginBrowse",
      "pluginInstallFromFile",
      "pluginSettings",
      "trustedPublishers",
      "storedData",
      "storedDataLocation",
    ],
  },
];

describe("Settings search: the review's probe searches (#8451)", () => {
  it.each(PROBES)("'$query' opens on $first, with only related rows", (probe) => {
    const options = { changedIds: CHANGED };
    const pages = rankMatchingCategories(probe.query, options);
    const rows = searchSettings(probe.query, options).map((s) => s.id);
    expect(pages[0]).toBe(probe.first);
    for (const page of probe.notPages ?? []) expect(pages).not.toContain(page);
    for (const row of probe.rows ?? []) expect(rows).toContain(row);
    for (const row of probe.notRows ?? []) expect(rows).not.toContain(row);
  });

  it("finds nothing for 'zzqq'", () => {
    expect(rankMatchingCategories("zzqq")).toEqual([]);
    expect(searchSettings("zzqq")).toEqual([]);
  });

  it("lists Updates before the Plugins update row for 'update'", () => {
    const pages = rankMatchingCategories("update");
    expect(pages.indexOf("updates")).toBeLessThan(pages.indexOf("plugins"));
  });
});

describe("searchSettings (#8451)", () => {
  it("drops rows found only in their description while others match better", () => {
    // "Reset all settings" only says saved passwords stay.
    expect(searchSettings("password").map((s) => s.id)).not.toContain("resetAllSettings");
  });

  it("keeps description matches when nothing matches better", () => {
    const query = "passphrase-locked";
    expect(searchSettings(query).map((s) => s.id)).toContain("backupRestore");
  });
});

describe("namesSetting (#8451)", () => {
  const keybindings = SETTINGS_REGISTRY.find((s) => s.id === "keybindings")!;

  it.each(["shortcut", "keyboard", "keybinding", "reset shortcuts"])(
    "shows the shortcut table for '%s'",
    (query) => expect(namesSetting(keybindings, query)).toBe(true)
  );

  it.each(["reset", "conflict shortcuts"])("only links to the table for '%s'", (query) => {
    expect(namesSetting(keybindings, query)).toBe(false);
  });
});

describe("Plugins page search gating (#8451)", () => {
  // Each Plugins entry must gate a block in SettingsPanel, or a search that
  // matches only it would show the page's heading with nothing under it.
  const panel = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "SettingsPanel.tsx"),
    "utf8"
  );
  it.each(SETTINGS_REGISTRY.filter((s) => s.category === "plugins").map((s) => s.id))(
    "gates a Plugins block on %s",
    (id) => expect(panel).toContain(`"${id}"`)
  );
});
