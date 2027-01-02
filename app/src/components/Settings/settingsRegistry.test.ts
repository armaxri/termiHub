import { describe, it, expect } from "vitest";
import {
  filterSettings,
  searchSettings,
  getMatchingCategories,
  SETTINGS_REGISTRY,
  CATEGORIES,
  CATEGORY_GROUPS,
} from "./settingsRegistry";
import { EXPERIMENTAL_SETTING_LABEL, EXPERIMENTAL_SETTING_PATH } from "@/utils/experimentalSetting";

describe("settingsRegistry", () => {
  describe("filterSettings", () => {
    it("finds Passwords by the system store's Windows and Linux names (#7183)", () => {
      for (const query of ["credential manager", "keyring", "secret service", "kwallet"]) {
        const ids = filterSettings(query).map((s) => s.id);
        expect(ids, query).toContain("credentialStorageMode");
      }
    });

    it("returns all settings for empty query", () => {
      expect(filterSettings("", { experimental: true })).toEqual(SETTINGS_REGISTRY);
      expect(filterSettings("  ", { experimental: true })).toEqual(SETTINGS_REGISTRY);
    });

    it("omits experimental-only entries unless experimental features are on (#5365)", () => {
      const experimentalIds = SETTINGS_REGISTRY.filter((s) => s.experimental).map((s) => s.id);
      expect(experimentalIds).toContain("rdpTrustedCertificates");
      // Default (gate off): neither an empty query nor any synonym reaches them.
      expect(filterSettings("").some((s) => s.experimental)).toBe(false);
      for (const query of ["rdp", "remote desktop", "certificate", "fingerprint", "mitm"]) {
        expect(filterSettings(query).some((s) => s.id === "rdpTrustedCertificates")).toBe(false);
        expect(
          filterSettings(query, { experimental: false }).some(
            (s) => s.id === "rdpTrustedCertificates"
          )
        ).toBe(false);
        expect(
          filterSettings(query, { experimental: true }).some(
            (s) => s.id === "rdpTrustedCertificates"
          )
        ).toBe(true);
      }
      // "rdp" matches nothing else, so its category is not highlighted while gated.
      expect(getMatchingCategories("rdp").has("trusted-hosts")).toBe(false);
      expect(getMatchingCategories("rdp", { experimental: true }).has("trusted-hosts")).toBe(true);
    });

    it("matches by label", () => {
      const results = filterSettings("Font Size");
      expect(results.some((s) => s.id === "fontSize")).toBe(true);
    });

    it("matches by keyword", () => {
      const results = filterSettings("monospace");
      expect(results.some((s) => s.id === "fontFamily")).toBe(true);
    });

    it("finds the imported workspace confirmations by allowlist and imported (#4445)", () => {
      for (const query of ["allowlist", "imported", "revoke"]) {
        const results = filterSettings(query);
        expect(results.some((s) => s.id === "workspaceImportConfirmations")).toBe(true);
      }
    });

    it("finds both Import & migration groups by their names (#6581)", () => {
      const fromTool = filterSettings("from another tool").map((s) => s.id);
      expect(fromTool).toEqual(
        expect.arrayContaining(["importMobaxterm", "importSshConfig", "importInventory"])
      );
      expect(fromTool).not.toContain("importExportConnections");
      const between = filterSettings("Between termiHub installs").map((s) => s.id);
      expect(between).toEqual(
        expect.arrayContaining([
          "importExportConnections",
          "importExportAutomations",
          "importExportWorkspaces",
        ])
      );
      expect(between).not.toContain("importMobaxterm");
      for (const query of ["from another tool", "between termiHub installs"]) {
        expect(getMatchingCategories(query).has("import")).toBe(true);
      }
    });

    it("finds the MobaXterm import by mobaxterm, import and migrate (#4850)", () => {
      for (const query of ["mobaxterm", "import", "migrate", "MobaXterm"]) {
        const results = filterSettings(query);
        expect(results.some((s) => s.id === "importMobaxterm")).toBe(true);
        expect(getMatchingCategories(query).has("import")).toBe(true);
      }
    });

    it("matches by description", () => {
      const results = filterSettings("scrollback buffer");
      expect(results.some((s) => s.id === "scrollbackBuffer")).toBe(true);
    });

    it("is case insensitive", () => {
      const results = filterSettings("CURSOR");
      expect(results.length).toBeGreaterThanOrEqual(2);
      expect(results.some((s) => s.id === "cursorStyle")).toBe(true);
      expect(results.some((s) => s.id === "cursorBlink")).toBe(true);
    });

    it("still finds settings by their old Title Case labels (#5391)", () => {
      const oldLabels: [string, string][] = [
        ["Font Family", "fontFamily"],
        ["Restore Last Session on Startup", "restoreLastSessionOnStartup"],
        ["Warn Before a Large Port Scan", "warnLargePortScan"],
        ["Provide X Server Automatically", "provideXServerAutomatically"],
        ["Check for Plugin Updates Automatically", "pluginUpdateCheckEnabled"],
        ["Command Marks (Shell Hook) by Default", "defaultShellIntegration"],
        // The labels before #5633 grouped both toggles under Terminal ▸ Command marks.
        ["Command marks by default", "defaultShellIntegration"],
        ["Command status marks", "terminalCommandDecorations"],
      ];
      for (const [query, id] of oldLabels) {
        expect(filterSettings(query).some((s) => s.id === id)).toBe(true);
      }
    });

    it("returns empty for non-matching query", () => {
      expect(filterSettings("xyznonexistent")).toHaveLength(0);
    });
  });

  describe("getMatchingCategories", () => {
    it("finds every category by its name in the nav (#6399)", () => {
      // The compact strip shows most categories as an icon or a row in More;
      // typing the name seen in a tooltip or the menu has to find it.
      const missed = CATEGORIES.filter(
        (c) => !getMatchingCategories(c.label, { experimental: true }).has(c.id)
      ).map((c) => c.id);
      expect(missed).toEqual([]);
    });

    it("returns all categories for empty query", () => {
      const cats = getMatchingCategories("");
      for (const cat of CATEGORIES) {
        if (cat.id !== "external-files") {
          expect(cats.has(cat.id)).toBe(true);
        }
      }
    });

    it("returns only the matching category", () => {
      const cats = getMatchingCategories("theme");
      expect(cats.has("appearance")).toBe(true);
      expect(cats.has("terminal")).toBe(false);
    });

    it("returns security category for credential search", () => {
      const cats = getMatchingCategories("credential");
      expect(cats.has("security")).toBe(true);
      expect(cats.has("general")).toBe(false);
    });
  });

  describe("information architecture", () => {
    const categoryOf = (id: string) => SETTINGS_REGISTRY.find((s) => s.id === id)?.category;

    it("splits Security by task without renaming a setting (#6677)", () => {
      for (const id of [
        "credentialStorageMode",
        "credentialAutoLockMinutes",
        "savedConnectionSecrets",
        "sharedCredentials",
        "credentialVaultBackup",
      ]) {
        expect(categoryOf(id), id).toBe("security");
      }
      for (const id of ["sshTrustedHostKeys", "rdpTrustedCertificates"]) {
        expect(categoryOf(id), id).toBe("trusted-hosts");
      }
      expect(categoryOf("workspaceImportConfirmations")).toBe("trusted-hosts");
      expect(categoryOf("workflowLocalProcess")).toBe("local-programs");
    });

    it("puts Local programs beside Schedules and Trusted hosts under Security (#6677)", () => {
      const group = (id: string) => CATEGORY_GROUPS.find((g) => g.id === id)?.categories;
      expect(group("automation")).toEqual(["schedules", "local-programs"]);
      expect(group("security")?.slice(0, 2)).toEqual(["security", "trusted-hosts"]);
      const label = (id: string) => CATEGORIES.find((c) => c.id === id)?.label;
      expect(label("security")).toBe("Passwords");
      expect(label("trusted-hosts")).toBe("Trusted hosts");
      expect(label("local-programs")).toBe("Local programs");
    });

    it("still finds every moved section by its old words and its new page (#6677)", () => {
      const finds = (query: string, id: string) =>
        filterSettings(query, { experimental: true }).some((s) => s.id === id);
      for (const id of [
        "sshTrustedHostKeys",
        "rdpTrustedCertificates",
        "workspaceImportConfirmations",
        "workflowLocalProcess",
      ]) {
        expect(finds("security", id), id).toBe(true);
      }
      expect(finds("trusted hosts", "sshTrustedHostKeys")).toBe(true);
      expect(finds("host key", "sshTrustedHostKeys")).toBe(true);
      expect(finds("local programs", "workflowLocalProcess")).toBe(true);
      expect(finds("allowlist", "workflowLocalProcess")).toBe(true);
      expect(finds("automation", "workflowLocalProcess")).toBe(true);
      expect(finds("passwords", "credentialStorageMode")).toBe(true);
    });

    it("files the host-monitoring settings under Monitoring (#5775)", () => {
      for (const id of ["powerMonitoring", "monitorLocalShells", "statusBarMetrics"]) {
        expect(categoryOf(id)).toBe("monitoring");
        // The pre-#5775 home was External files ▸ Advanced; its words still find them.
        for (const query of ["monitoring", "advanced", "external"]) {
          expect(filterSettings(query).some((s) => s.id === id)).toBe(true);
        }
      }
    });

    it("files the File browser default with the connection defaults (#5786, #5860)", () => {
      expect(categoryOf("fileBrowser")).toBe("connection-defaults");
      // The old homes' words (External files ▸ Advanced, General) and the new ones all find it.
      for (const query of [
        "file browser",
        "sftp",
        "advanced",
        "external",
        "general",
        "new connection",
        "connection defaults",
      ]) {
        expect(
          filterSettings(query).some((s) => s.id === "fileBrowser"),
          query
        ).toBe(true);
      }
      // External files now holds only the external connection file list.
      expect(
        SETTINGS_REGISTRY.filter((s) => s.category === "external-files").map((s) => s.id)
      ).toEqual(["externalConnectionFiles"]);
    });

    it("routes every setting to a category that exists in the nav", () => {
      const navIds = new Set(CATEGORIES.map((c) => c.id));
      for (const setting of SETTINGS_REGISTRY) {
        expect(navIds.has(setting.category)).toBe(true);
      }
    });

    it("moves serial port scanning out of General into its own Serial category", () => {
      expect(categoryOf("serialPortScanPrefixes")).toBe("serial");
    });

    it("groups session restore + history under a Sessions category", () => {
      for (const id of [
        "restoreLastSessionOnStartup",
        "sessionHistoryEnabled",
        "sessionHistoryLimit",
        "showRecentSessions",
        "networkToolHistoryEnabled",
      ]) {
        expect(categoryOf(id)).toBe("sessions");
      }
    });

    it("groups confirm/warn prompts under a Safety Prompts category", () => {
      for (const id of [
        "closeLiveSessionConfirm",
        "confirmCloseBackgroundTab",
        "warnMultiLinePaste",
        "confirmUndoableDelete",
        "warnLargePortScan",
        "warnLargePingSweep",
      ]) {
        expect(categoryOf(id)).toBe("safety-prompts");
      }
    });

    it("groups X server provisioning under an X Server category", () => {
      for (const id of ["provideXServerAutomatically", "stopXServerWhenIdle"]) {
        expect(categoryOf(id)).toBe("x-server");
      }
    });

    it("files both command-mark toggles under Terminal, side by side (#5633)", () => {
      expect(categoryOf("terminalCommandDecorations")).toBe("terminal");
      expect(categoryOf("defaultShellIntegration")).toBe("terminal");
      const ids = SETTINGS_REGISTRY.map((s) => s.id);
      expect(ids.indexOf("defaultShellIntegration")).toBe(
        ids.indexOf("terminalCommandDecorations") + 1
      );
    });

    it("keeps the default shell, where New terminal starts, the diagnostics controls, and the experimental flag in General", () => {
      const general = SETTINGS_REGISTRY.filter((s) => s.category === "general").map((s) => s.id);
      expect(general).toEqual([
        "defaultShell",
        // Settings ▸ General ▸ New terminal starts in (#8847).
        "newTerminalStartFolder",
        "fileLogLevel",
        "showCrashReportNotice",
        "experimentalFeaturesEnabled",
      ]);
    });
  });

  describe("settings grouped by object (#5860)", () => {
    const categoryOf = (id: string) => SETTINGS_REGISTRY.find((s) => s.id === id)?.category;
    /** Each moved setting, where it was, and where it is. */
    const MOVED: [id: string, was: string, now: string][] = [
      ["defaultUser", "general", "connection-defaults"],
      ["defaultSshKeyPath", "general", "connection-defaults"],
      ["defaultX11Forwarding", "general", "connection-defaults"],
      ["fileBrowser", "general", "connection-defaults"],
    ];

    it.each(MOVED)("files %s under %s's successor %s", (id, _was, now) => {
      expect(categoryOf(id)).toBe(now);
    });

    it.each(MOVED)("finds %s by its old category word %s and its new one", (id, was, now) => {
      for (const query of [was, now, "connections"]) {
        expect(
          filterSettings(query).some((s) => s.id === id),
          query
        ).toBe(true);
      }
    });

    it("finds what was in the folded Advanced group by that word, and by its own", () => {
      for (const [id, own] of [
        ["schedules", "schedules"],
        ["pluginSettings", "plugins"],
        ["importSshConfig", "import"],
        ["portableMode", "portable"],
        ["provideXServerAutomatically", "x server"],
      ]) {
        for (const query of ["advanced", own]) {
          expect(
            filterSettings(query).some((s) => s.id === id),
            `${id}: ${query}`
          ).toBe(true);
        }
      }
    });

    it("finds the master-password store, which its card calls a vault", () => {
      expect(filterSettings("vault").map((s) => s.id)).toContain("credentialStorageMode");
    });

    it("finds Host monitoring by its old name", () => {
      expect(filterSettings("power monitoring").map((s) => s.id)).toContain("powerMonitoring");
    });

    it("finds the one password backup by its old name and actions", () => {
      for (const query of ["credential vault backup", "export vault", "import vault"]) {
        const ids = filterSettings(query).map((s) => s.id);
        expect(ids, query).toContain("credentialVaultBackup");
        // The older-export row on Backup & restore, on its own since #8451.
        expect(ids, query).toContain("backupOlderPasswordExport");
      }
    });
  });

  describe("the experimental-features setting has one name (#5363)", () => {
    it("is labelled with the shared name every pointer to it uses", () => {
      const entry = SETTINGS_REGISTRY.find((s) => s.id === "experimentalFeaturesEnabled");
      expect(entry?.label).toBe(EXPERIMENTAL_SETTING_LABEL);
      expect(EXPERIMENTAL_SETTING_LABEL).toBe("Allow experimental features");
      expect(EXPERIMENTAL_SETTING_PATH).toBe("Settings ▸ General ▸ Allow experimental features");
    });

    it("is found by searching for the name pointers use", () => {
      expect(
        filterSettings("allow experimental features").some(
          (s) => s.id === "experimentalFeaturesEnabled"
        )
      ).toBe(true);
    });
  });

  describe("the startup restore setting names tabs, not the session (#7078)", () => {
    const restore = () => SETTINGS_REGISTRY.find((s) => s.id === "restoreLastSessionOnStartup")!;

    it("is labeled by the tabs it reopens", () => {
      expect(restore().label).toBe("Reopen last tabs on startup");
      expect(restore().description).not.toMatch(/previous session/i);
      expect(restore().description).toContain("Shells start fresh");
    });

    it.each(["restore last session", "restore previous session", "restore session", "reopen"])(
      "is still found by %s",
      (query) => {
        expect(filterSettings(query).map((s) => s.id)).toContain("restoreLastSessionOnStartup");
      }
    );
  });

  describe("search follows relocated settings", () => {
    it("still finds serial scanning by keyword and routes it to Serial", () => {
      expect(filterSettings("ttyAMA").some((s) => s.id === "serialPortScanPrefixes")).toBe(true);
      expect(getMatchingCategories("serial port").has("serial")).toBe(true);
    });

    it("still finds session history and routes it to Sessions", () => {
      expect(filterSettings("recent sessions").some((s) => s.id === "sessionHistoryEnabled")).toBe(
        true
      );
      expect(getMatchingCategories("session history").has("sessions")).toBe(true);
    });

    it("still finds X server provisioning and routes it to X Server", () => {
      expect(filterSettings("x11").some((s) => s.id === "provideXServerAutomatically")).toBe(true);
      expect(getMatchingCategories("x server").has("x-server")).toBe(true);
    });

    it("still finds the close confirmations and routes them to Safety Prompts", () => {
      expect(getMatchingCategories("confirm close").has("safety-prompts")).toBe(true);
      expect(getMatchingCategories("ping sweep").has("safety-prompts")).toBe(true);
    });
  });

  describe("close-confirmation labels are precise and differentiated", () => {
    const labelOf = (id: string) => SETTINGS_REGISTRY.find((s) => s.id === id)?.label;

    it("offers one live-session close choice instead of two overlapping toggles (#5844)", () => {
      expect(labelOf("closeLiveSessionConfirm")).toBe("Ask before closing a live session");
      expect(labelOf("confirmCloseTabOnShortcut")).toBeUndefined();
      expect(labelOf("confirmCloseLiveSession")).toBeUndefined();
    });

    it("words the background session tab's confirm like the other close prompts (#10158)", () => {
      expect(labelOf("confirmCloseBackgroundTab")).toBe(
        "Ask before closing a background session tab"
      );
      expect(labelOf("confirmCloseAttachedTab")).toBeUndefined();
    });

    it("gives the two adjacent close settings distinct labels", () => {
      const labels = ["closeLiveSessionConfirm", "confirmCloseBackgroundTab"].map(labelOf);
      expect(new Set(labels).size).toBe(2);
    });
  });

  describe("file manager integration category (#5616)", () => {
    it("is named for the menu entry it adds, not OSC 133 shell integration (#5845)", () => {
      expect(CATEGORIES.find((c) => c.id === "shell-integration")?.label).toBe("Open in termiHub");
    });

    it("is found by its name and its earlier names", () => {
      for (const query of [
        "open in termihub",
        "file manager integration",
        "shell integration",
        "finder",
        "explorer",
      ]) {
        expect(getMatchingCategories(query).has("shell-integration")).toBe(true);
      }
    });
  });

  describe("Ask before deletes that can be undone (#10212)", () => {
    const ids = (query: string) => searchSettings(query).map((s) => s.id);

    it("is found from every delete whose confirm offers Don't ask again", () => {
      for (const query of [
        "delete workspace",
        "delete agent",
        "agent delete",
        "delete remote agent",
        "delete monitor",
        "delete automation",
        "delete schedule",
        "delete wake-on-lan",
        "delete service",
        "delete file server",
        "delete tunnel",
        "delete theme",
        "delete connection",
        "delete folder",
        "don't ask again",
      ]) {
        expect(ids(query), query).toContain("confirmUndoableDelete");
      }
    });

    it("is labelled Ask before, and its old label still finds it", () => {
      const entry = SETTINGS_REGISTRY.find((s) => s.id === "confirmUndoableDelete")!;
      expect(entry.label).toBe("Ask before deletes that can be undone");
      expect(ids("confirm before deletes that can be undone")).toContain("confirmUndoableDelete");
      expect(ids("ask before deletes")).toContain("confirmUndoableDelete");
    });

    it("names every kind it governs in its description", () => {
      const entry = SETTINGS_REGISTRY.find((s) => s.id === "confirmUndoableDelete")!;
      for (const noun of [
        "connection",
        "agent",
        "automation",
        "workspace",
        "schedule",
        "monitor",
        "Wake-on-LAN",
        "theme",
        "tunnel",
        "file server",
      ]) {
        expect(entry.description, noun).toContain(noun);
      }
    });
  });

  describe("stored data and reset (#6814)", () => {
    it("is found under clear, delete and privacy; the reset under reset (#8451)", () => {
      // Each row has its own entry since #8451, so a search shows only its rows.
      const ids = (query: string) => filterSettings(query).map((s) => s.id);
      expect(ids("clear")).toContain("storedDataSessionHistory");
      expect(ids("delete")).toContain("storedDataSavedPasswords");
      expect(ids("privacy")).toContain("storedData");
      expect(ids("reset")).toContain("resetAllSettings");
      // Resetting settings clears nothing, so "clear" does not list it.
      expect(ids("clear")).not.toContain("resetAllSettings");
    });

    it("finds delete all saved passwords and the settings reset by name", () => {
      expect(filterSettings("delete all saved passwords").map((s) => s.id)).toContain(
        "storedDataSavedPasswords"
      );
      expect(filterSettings("reset all settings").map((s) => s.id)).toEqual(["resetAllSettings"]);
    });

    it("sits beside Backup & restore", () => {
      expect(getMatchingCategories("stored data").has("backup")).toBe(true);
    });

    it("is found by where the data lives (#7140)", () => {
      for (const query of [
        "data folder",
        "config folder",
        "settings file",
        "settings.json",
        "where is my data",
      ]) {
        expect(
          filterSettings(query).map((s) => s.id),
          query
        ).toContain("storedDataLocation");
      }
    });
  });
});
