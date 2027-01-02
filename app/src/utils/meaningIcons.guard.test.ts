// @vitest-environment node
/**
 * One glyph, one meaning (#8078, #8089). A connection type's glyph is how a user
 * tells an SSH row from a local one at a glance, so it must not also mean
 * "terminal", "command" or "checking" elsewhere. This guard scans the app's
 * production sources for lucide imports that resolve to a guarded
 * connection-type glyph (aliases such as `TerminalSquare` included) and fails
 * unless the file is listed for that type, i.e. it draws the glyph for the
 * same type. Generic meanings take their glyph from `MEANING_ICONS`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as lucide from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getConnectionTypeIconInfo } from "./connectionIcons";
import { MEANING_ICONS, MEANING_TONE_CLASS, type IconMeaning } from "./meaningIcons";
import { SERVICE_KIND_ICONS } from "./serviceKindIcons";
import { STOP_ICON_CLASS, StopIcon } from "@/components/ui/StopIcon";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import { SESSION_END_ICONS } from "@/components/Terminal/sessionEndIcons";
import { STATUS_ICON } from "@/components/Terminal/tabStatusIcons";
import { pluginStateMark } from "@/components/Plugins/pluginStateMark";
import { runOutcomeGlyph } from "@/components/AutomationSidebar/RunOutcomeIcon";
import { deriveTabStatus, type TabStatusMaps } from "./tabStatus";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const TYPE_ICON_MAP = path.join("utils", "connectionIcons.tsx");
const MEANING_MAP = path.join("utils", "meaningIcons.ts");
const KIND_MAP = path.join("utils", "serviceKindIcons.ts");

/**
 * Guarded types and the files allowed to draw their glyph directly, besides
 * the type-icon map itself. Every entry draws the glyph for that same type.
 */
const ALLOWED: Record<string, string[]> = {
  ssh: [],
  serial: [
    // Settings ▸ Serial, the agent's "New serial session", the serial status
    // chip and the serial port quick picks: all mean a serial connection.
    path.join("components", "Settings", "SettingsPanel.tsx"),
    path.join("components", "Sidebar", "AgentNewSerialSessionItem.tsx"),
    path.join("components", "StatusBar", "SessionChips.tsx"),
    path.join("components", "Terminal", "SerialPortQuickPicks.tsx"),
  ],
  telnet: [],
  // The spawn picker's container target is a Docker/Podman container.
  docker: [path.join("components", "Spawn", "SpawnPicker.tsx")],
  vnc: [],
  rdp: [],
  // The shell `>_` is the local-shell type and also an agent shell session
  // (`remote-session` shares it in the type-icon map), so it marks shells only:
  // the spawn picker's local shells, the open-connections local and agent
  // shell sessions, and an agent's "New shell session" (its menu's words and
  // glyphs live in agentRowAction.ts, #8522).
  local: [
    path.join("components", "OpenConnections", "OpenConnectionsModal.tsx"),
    path.join("components", "Sidebar", "AgentNode", "agentRowAction.ts"),
    path.join("components", "Spawn", "SpawnPicker.tsx"),
  ],
  // The server glyph is a remote agent: its sidebar row, empty section and drag
  // preview, its open-connections rows, a tunnel hosted on an agent, and an
  // offline agent's line in Services (#8163), and making one from a saved SSH
  // connection: its row item and palette entry (#9470). Services and SSH hosts
  // take MEANING_ICONS.service / .host (#8089).
  remote: [
    path.join("components", "CommandPalette", "paletteAgentEntries.ts"),
    path.join("components", "OpenConnections", "OpenConnectionsModal.tsx"),
    path.join("components", "ServicesSidebar", "AgentHeader.tsx"),
    path.join("components", "Sidebar", "ConnectionList.tsx"),
    path.join("components", "Sidebar", "ConnectionRowMenuItems.tsx"),
    path.join("components", "TunnelEditor", "TunnelChainPreviewDialog.tsx"),
    path.join("components", "TunnelEditor", "TunnelEditor.tsx"),
  ],
};

/** Production `.ts`/`.tsx` files under app/src, relative to it. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (
      /\.tsx?$/.test(name) &&
      !/\.(test|spec)\.tsx?$/.test(name) &&
      !/\.d\.ts$/.test(name)
    ) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

const LUCIDE_IMPORT = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']lucide-react["']/g;

/** The lucide export names a source file imports. */
function lucideImports(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(LUCIDE_IMPORT)) {
    for (const raw of match[1].split(",")) {
      const name = raw
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)[0];
      if (name) names.push(name);
    }
  }
  return names;
}

const LUCIDE = lucide as unknown as Record<string, unknown>;
const SOURCES = productionSources().map((file) => ({
  file,
  imports: lucideImports(readFileSync(path.join(SRC, file), "utf8")),
}));

describe("connection-type glyphs mean their type only (#8078)", () => {
  it("scans the sources and resolves every guarded type's glyph", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(SOURCES.find((s) => s.file === TYPE_ICON_MAP)?.imports).toContain("SquareTerminal");
    const unresolved = Object.keys(ALLOWED).filter((t) => !getConnectionTypeIconInfo(t).component);
    expect(unresolved).toEqual([]);
  });

  it.each(Object.keys(ALLOWED))(
    "only the type-icon map and %s's own surfaces import its glyph",
    (type) => {
      const glyph = getConnectionTypeIconInfo(type).component;
      const allowed = new Set([TYPE_ICON_MAP, ...ALLOWED[type]]);
      const offenders = SOURCES.filter(
        ({ file, imports }) => !allowed.has(file) && imports.some((n) => LUCIDE[n] === glyph)
      ).map(({ file }) => file);
      // A generic meaning takes its glyph from MEANING_ICONS (utils/meaningIcons.ts).
      expect(offenders).toEqual([]);
    }
  );

  it("keeps the allowlist honest: every listed file still draws the glyph", () => {
    const stale = Object.entries(ALLOWED).flatMap(([type, files]) => {
      const glyph = getConnectionTypeIconInfo(type).component;
      return files
        .filter((file) => {
          const source = SOURCES.find((s) => s.file === file);
          return !source?.imports.some((n) => LUCIDE[n] === glyph);
        })
        .map((file) => `${type}: ${file}`);
    });
    expect(stale).toEqual([]);
  });
});

/**
 * Action glyphs that meant five things before #8177 (the pulse stood for Ping,
 * the Network tools submenu, a monitor's Open, a service's Activity and Open
 * connections). Each now has one meaning, so only the meaning map imports it:
 * a surface takes it as `MEANING_ICONS.<meaning>`.
 */
const ACTION_MEANINGS: IconMeaning[] = [
  "ping",
  "networkTools",
  "openConnections",
  "serviceActivity",
  "hostStats",
  // A failure and a warning (#8214): the triangle meant "failed" on tabs, the
  // agent setup strip and confirm dialogs, and "wants a look" in the sidebar,
  // so a failure and a warning differed by colour alone (WCAG 1.4.1). Every
  // surface now draws them as MEANING_ICONS.failure / .warning.
  "failure",
  "warning",
  // The plug meant Connect on an agent, "keeps running in the background", an
  // SSH hop and DTR (#8266); the bolt meant Automations, Quick connect, Retry
  // now and Wake (#8267). Each now means one thing.
  "keepsRunning",
  "automation",
  // The unplug meant Disconnect, a lost link, a lost session and a deleted
  // connection (#8274, #8275). It now means Disconnect only; a deleted
  // connection draws the broken link, which nothing else draws.
  "disconnect",
  "connectionGone",
  // Up drew the corner arrow in the sidebar and the straight up arrow (the
  // transfer queue's upload) in a transfer pane (#8315). Both now take it here.
  "upFolder",
  // A tab's unseen output and its bell (#8360): only the meaning map imports
  // the small dot and the ringing bell, so neither means anything else.
  "newOutput",
  "terminalBell",
  // An editor's unsaved changes drew a hand-rolled grey dot beside the
  // new-output dot (#8442): it now takes its own glyph from the map.
  "unsavedChanges",
  // Copy (the file), Copy name and Copy path drew one glyph side by side in a
  // file row's menu (#8394). The two text copies now take their own glyphs.
  "copyName",
  "copyPath",
  // Duplicate drew the plain copy glyph beside a service's Copy address
  // (#8419): it now takes its own, the copy glyph with a plus.
  "duplicate",
  // Send Ctrl+Alt+Del drew the keyboard beside the remote desktop toolbar's
  // keyboard chip, which says where the keystrokes go (#8477).
  "ctrlAltDel",
  // Restore from backup drew the import glyph beside "Import from another
  // tool…" on the start screen (#8537): it now takes its own.
  "restoreBackup",
  // Update drew the circled up arrow on the agent row, badge and strip and the
  // straight up arrow on the Update agent dialog's button (#8521).
  "update",
  // Running sessions… drew the shell `>_` beside New shell session (#8522).
  "runningSessions",
  // Report a problem drew the bug in the gear menu, Settings and the viewer but
  // a speech bubble on the crash screens; Export diagnostics had no glyph in
  // the crash viewer (#8573). Each now draws its one glyph from the map.
  "reportProblem",
  "exportDiagnostics",
  // Update drew the Retry glyph in the workspace toolbar (#8546): saving over
  // the active workspace now takes its own glyph, which only the map imports.
  "updateSaved",
  // Maximize panel and its Restore (#8864): the maximized view drew the
  // modal's close X, which read as closing the tab.
  "maximizePanel",
  "restorePanel",
  // The first-contact trust prompt drew the checked shield, which means
  // "trusted", on a key nobody had checked (#8844). It now draws the shield
  // with a question mark, which only the map imports.
  "unverifiedIdentity",
  // The remote desktop toolbar's Files button drew the open folder, which the
  // Files popover's "Browse remote files…" draws for the File browser (#9769).
  // It now draws its own glyph, which only the map imports.
  "remoteDesktopFiles",
];

describe("one action glyph, one meaning (#8177)", () => {
  it("gives every meaning its own glyph", () => {
    const byGlyph = new Map<unknown, string[]>();
    for (const [meaning, glyph] of Object.entries(MEANING_ICONS))
      byGlyph.set(glyph, [...(byGlyph.get(glyph) ?? []), meaning]);
    const shared = [...byGlyph.values()].filter((m) => m.length > 1);
    expect(shared).toEqual([]);
  });

  it("keeps the meaning glyphs apart from the connection-type glyphs", () => {
    const typeGlyphs = new Set(
      Object.keys(ALLOWED).map((t) => getConnectionTypeIconInfo(t).component)
    );
    const clashes = Object.entries(MEANING_ICONS)
      .filter(([, glyph]) => typeGlyphs.has(glyph))
      .map(([meaning]) => meaning);
    expect(clashes).toEqual([]);
  });

  it.each(ACTION_MEANINGS)("only the meaning map imports the %s glyph", (meaning) => {
    const glyph = MEANING_ICONS[meaning];
    const offenders = SOURCES.filter(
      ({ file, imports }) => file !== MEANING_MAP && imports.some((n) => LUCIDE[n] === glyph)
    ).map(({ file }) => file);
    // Draw it as MEANING_ICONS.<meaning>, and only for that meaning.
    expect(offenders).toEqual([]);
  });
});

/**
 * The workspace sidebar (#8546): Update drew the Retry glyph and Launch imported
 * the play triangle directly. Every file in the sidebar draws a meaning glyph
 * from the map, so Launch and Connect are one glyph and Update is not Retry.
 */
describe("the workspace sidebar draws its meaning glyphs from the map (#8546)", () => {
  const dir = path.join("components", "WorkspaceSidebar");
  const meaningGlyphs = new Set<unknown>(Object.values(MEANING_ICONS));
  const read = (file: string) => readFileSync(path.join(SRC, dir, file), "utf8");

  it("imports no meaning glyph from lucide directly", () => {
    const files = SOURCES.filter(({ file }) => file.startsWith(dir + path.sep));
    expect(files.map(({ file }) => file)).toContain(path.join(dir, "WorkspaceSidebar.tsx"));
    const offenders = files.flatMap(({ file, imports }) =>
      imports.filter((n) => meaningGlyphs.has(LUCIDE[n])).map((n) => `${file}: ${n}`)
    );
    expect(offenders).toEqual([]);
  });

  it("draws Update with its own glyph, never Retry's", () => {
    expect(MEANING_ICONS.updateSaved).not.toBe(MEANING_ICONS.retry);
    expect(read("WorkspaceSidebar.tsx")).toContain("MEANING_ICONS.updateSaved");
  });

  it("draws Launch, the row action and the menu item, as Connect", () => {
    const item = read("WorkspaceListItem.tsx");
    expect(item.match(/<MEANING_ICONS\.connect\b/g)).toHaveLength(2);
  });
});

/**
 * Unsaved changes and new output (#8442): an editor's unsaved mark was a plain
 * grey CSS disc and a terminal's new output the small grey dot, so a strip with
 * both showed two grey dots meaning different things.
 */
describe("unsaved changes and new output look apart (#8442)", () => {
  const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
  it("gives unsaved changes a glyph that is not a dot", () => {
    expect(MEANING_ICONS.unsavedChanges).not.toBe(MEANING_ICONS.newOutput);
    for (const dot of [LUCIDE.Circle, LUCIDE.CircleSmall, LUCIDE.Dot, LUCIDE.CircleDot])
      expect(MEANING_ICONS.unsavedChanges).not.toBe(dot);
  });

  it("draws the tab's unsaved mark from the meaning map, not a CSS dot", () => {
    const tab = read(path.join("components", "Terminal", "Tab.tsx"));
    expect(tab).toContain("MEANING_ICONS.unsavedChanges");
    const css = read(path.join("components", "Terminal", "TabBar.css"));
    expect(css).not.toContain("tab__dirty-dot");
  });
});

/**
 * Duplicate and Copy (#8419): a service's menu drew Copy address and Duplicate
 * with one glyph. Every list's Duplicate draws the duplicate glyph through the
 * shared menu item, and a service row's Duplicate button the same one.
 */
describe("Duplicate has its own glyph (#8419)", () => {
  const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
  it("is not the plain copy glyph", () => {
    expect(MEANING_ICONS.duplicate).not.toBe(LUCIDE.Copy);
  });

  it.each([
    path.join("components", "ui", "RowMenuItems.tsx"),
    path.join("components", "ServiceListItem", "ServiceListItem.tsx"),
  ])("%s draws Duplicate from the meaning map", (file) => {
    expect(read(file)).toContain("MEANING_ICONS.duplicate");
  });
});

/**
 * Copy, Copy name and Copy path (#8394): the plain copy glyph copies the file
 * or item itself, so the two text copies draw their own meaning glyphs on
 * every surface that offers them.
 */
describe("Copy name and Copy path have their own glyphs (#8394)", () => {
  const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
  it("gives Copy name and Copy path glyphs apart from the plain copy glyph", () => {
    expect(MEANING_ICONS.copyName).not.toBe(LUCIDE.Copy);
    expect(MEANING_ICONS.copyPath).not.toBe(LUCIDE.Copy);
    expect(MEANING_ICONS.copyName).not.toBe(MEANING_ICONS.copyPath);
  });

  it.each([
    [path.join("components", "Sidebar", "FileEntryMenuRows.tsx"), "copyName"],
    [path.join("components", "Sidebar", "FileEntryMenuRows.tsx"), "copyPath"],
    [path.join("components", "Sidebar", "fileBrowserHeaderActions.tsx"), "copyPath"],
    [path.join("components", "Sidebar", "FileBrowserPathBar.tsx"), "copyPath"],
    [path.join("components", "Sidebar", "FileBrowserBreadcrumbs.tsx"), "copyPath"],
    [path.join("components", "Settings", "DataLocationRow.tsx"), "copyPath"],
  ])("%s draws its %s item from the meaning map", (file, meaning) => {
    expect(read(file)).toContain(`<MEANING_ICONS.${meaning} `);
  });

  it("never draws the plain copy glyph beside a Copy name or Copy path label", () => {
    const offenders = SOURCES.filter(({ file }) =>
      /<Copy\b[^>]*\/>\s*Copy (name|path)\b/.test(read(file))
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});

/**
 * A service-kind glyph means its kind and nothing else (#8198, #8202): only the
 * kind map imports one, and every surface draws it as
 * `SERVICE_KIND_ICONS.<kind>` (or `serviceKindIcon`), for that kind only.
 */
const KIND_GLYPHS = new Set<unknown>(Object.values(SERVICE_KIND_ICONS));
const importsKindGlyph = (imports: string[]) => imports.some((n) => KIND_GLYPHS.has(LUCIDE[n]));
const sourceOf = (file: string) => readFileSync(path.join(SRC, file), "utf8");

describe("service-kind glyphs mean their kind only (#8198)", () => {
  it("gives every kind of service its own glyph", () => {
    expect(KIND_GLYPHS.size).toBe(Object.keys(SERVICE_KIND_ICONS).length);
  });

  it("keeps the kind glyphs apart from the meaning and connection-type glyphs", () => {
    const others = new Set<unknown>([
      ...Object.values(MEANING_ICONS),
      ...Object.keys(ALLOWED).map((t) => getConnectionTypeIconInfo(t).component),
    ]);
    const clashes = Object.entries(SERVICE_KIND_ICONS)
      .filter(([, glyph]) => others.has(glyph))
      .map(([kind]) => kind);
    expect(clashes).toEqual([]);
  });

  it("only the kind map imports a kind glyph", () => {
    const offenders = SOURCES.filter(
      ({ file, imports }) => file !== KIND_MAP && importsKindGlyph(imports)
    ).map(({ file }) => file);
    // Draw it as SERVICE_KIND_ICONS.<kind> (utils/serviceKindIcons.ts), for that kind only;
    // another meaning takes another glyph (MEANING_ICONS where the meaning has one).
    expect(offenders).toEqual([]);
  });

  it("draws a service's row, its New ▾ entry and its tab from the one map", () => {
    // The row draws ServiceKindGlyph and the palette its entries from serviceGlyph
    // (#8500); the New ▾ entries and the tab take the glyph from the same map, so
    // they cannot drift.
    const uses: [string, RegExp][] = [
      [path.join("components", "ServicesSidebar", "newServiceEntries.ts"), /SERVICE_KIND_ICONS\[/],
      [path.join("components", "ServiceListItem", "ServiceKindGlyph.tsx"), /serviceGlyph\(/],
      [path.join("components", "CommandPalette", "paletteServiceEntries.ts"), /serviceGlyph\(/],
      [path.join("components", "ServiceListItem", "ServiceListItem.tsx"), /<ServiceKindGlyph\b/],
      [path.join("components", "Terminal", "Tab.tsx"), /serviceKindIcon\(/],
    ];
    const missing = uses.filter(([file, use]) => !use.test(sourceOf(file))).map(([f]) => f);
    expect(missing).toEqual([]);
  });
});

/**
 * A failure toast drew the crossed circle while every other failure drew the
 * crossed octagon (#8221). An agent's Abort and Stop reconnecting kept it until
 * #8245 gave stopping its own glyph (`MEANING_ICONS.stop`), so no production
 * file imports it now; a failure takes `MEANING_ICONS.failure`.
 */
const CROSSED_CIRCLE_ALLOWED: string[] = [];
const importsCrossedCircle = (imports: string[]) =>
  imports.some((n) => LUCIDE[n] === lucide.CircleX);

describe("a failure never draws the crossed circle (#8221)", () => {
  it("no production file imports the crossed circle", () => {
    const offenders = SOURCES.filter(
      ({ file, imports }) => !CROSSED_CIRCLE_ALLOWED.includes(file) && importsCrossedCircle(imports)
    ).map(({ file }) => file);
    // A failure draws MEANING_ICONS.failure (the crossed octagon).
    expect(offenders).toEqual([]);
  });

  it("keeps the crossed-circle allowlist honest", () => {
    const stale = CROSSED_CIRCLE_ALLOWED.filter(
      (file) => !importsCrossedCircle(SOURCES.find((s) => s.file === file)?.imports ?? [])
    );
    expect(stale).toEqual([]);
  });

  it("draws a failure / warning toast and its history row from the meaning map", () => {
    const uses: [string, RegExp][] = [
      [path.join("components", "ui", "Toast", "ToastProvider.tsx"), /=\s*MEANING_ICONS\.failure;/],
      [path.join("components", "ui", "Toast", "ToastProvider.tsx"), /=\s*MEANING_ICONS\.warning;/],
      [path.join("components", "ui", "Toast", "ToastProvider.tsx"), /error:\s*<FailureIcon\b/],
      [path.join("components", "ui", "Toast", "ToastProvider.tsx"), /warning:\s*<WarningIcon\b/],
      [
        path.join("components", "ui", "Toast", "NotificationHistory.tsx"),
        /error:\s*\{[^}]*Icon:\s*MEANING_ICONS\.failure\b/,
      ],
    ];
    const missing = uses.filter(([file, use]) => !use.test(sourceOf(file))).map(([, use]) => use);
    expect(missing).toEqual([]);
  });
});

/**
 * A plugin's page said its state another way than its row (#8227): a red
 * circle-! for a broken plugin, a blue "info" for a held-back one. The page
 * now draws the row's mark: the crossed octagon, the amber Blocked "no" sign,
 * the failure octagon for Crashed (#8286), all from `pluginStateMark`.
 */
const PLUGIN_STATE_SURFACES = [
  path.join("components", "Plugins", "PluginDetailPanel.tsx"),
  path.join("components", "Plugins", "PluginRow.tsx"),
  path.join("components", "Plugins", "pluginStateMark.ts"),
];
const OFF_MEANING_GLYPHS = new Set<unknown>([lucide.CircleAlert, lucide.Info]);

describe("a plugin's state draws its row's mark (#8227)", () => {
  it("no plugin state surface imports the circle-! or the info glyph", () => {
    const offenders = PLUGIN_STATE_SURFACES.filter((file) =>
      (SOURCES.find((s) => s.file === file)?.imports ?? []).some((n) =>
        OFF_MEANING_GLYPHS.has(LUCIDE[n])
      )
    );
    expect(offenders).toEqual([]);
  });

  it("the row and the page take the state's mark from the one function", () => {
    const uses: [string, RegExp][] = [
      [path.join("components", "Plugins", "PluginRow.tsx"), /pluginStateMark\(/],
      [path.join("components", "Plugins", "PluginDetailPanel.tsx"), /pluginStateMark\(/],
    ];
    const missing = uses.filter(([file, use]) => !use.test(sourceOf(file))).map(([f]) => f);
    expect(missing).toEqual([]);
  });
});

/**
 * The circle-! (`CircleAlert`, alias `AlertCircle`) meant "failed" on the
 * connect overlay, the remote-desktop overlay, the file editor and Settings,
 * and "wants a look" in the Update agent dialog, while every other failure drew
 * the crossed octagon and every warning the triangle (#8235). It has no meaning
 * of its own, so no production file imports it unless listed here with the one
 * thing it means there. The list is empty: form-field validation errors are
 * red "this input is wrong, it cannot be saved" messages, i.e. failures, so
 * they draw the octagon too (the design system's "an error notice" row), next
 * to the field hint's warning triangle.
 */
const CIRCLE_ALERT_ALLOWED: string[] = [];
const importsCircleAlert = (imports: string[]) =>
  imports.some((n) => LUCIDE[n] === lucide.CircleAlert);

describe("a failure or warning never draws the circle-! (#8235)", () => {
  it("resolves the alias the old surfaces imported to the same glyph", () => {
    expect(LUCIDE.AlertCircle).toBe(lucide.CircleAlert);
  });

  it("no production file outside the allowlist imports the circle-!", () => {
    const offenders = SOURCES.filter(
      ({ file, imports }) => !CIRCLE_ALERT_ALLOWED.includes(file) && importsCircleAlert(imports)
    ).map(({ file }) => file);
    // A failure draws MEANING_ICONS.failure (octagon), a warning MEANING_ICONS.warning (triangle).
    expect(offenders).toEqual([]);
  });

  it("keeps the circle-! allowlist honest", () => {
    const stale = CIRCLE_ALERT_ALLOWED.filter(
      (file) => !importsCircleAlert(SOURCES.find((s) => s.file === file)?.imports ?? [])
    );
    expect(stale).toEqual([]);
  });

  it("draws the former circle-! surfaces from the meaning map", () => {
    const failure = /<MEANING_ICONS\.failure\b/;
    const warning = /<MEANING_ICONS\.warning\b/;
    const uses: [string, RegExp][] = [
      [
        path.join("components", "ui", "ConnectProgress.tsx"),
        /failure:\s*\(?\s*<MEANING_ICONS\.failure\b/,
      ],
      [path.join("components", "Sidebar", "FileListingError.tsx"), failure],
      [path.join("components", "FileEditor", "EditorLoadError.tsx"), failure],
      [path.join("components", "FileEditor", "SaveErrorBanner.tsx"), failure],
      [path.join("components", "FileEditor", "FileConflictBanner.tsx"), warning],
      [path.join("components", "FileEditor", "FileGoneBanner.tsx"), warning],
      [path.join("components", "Settings", "settingsSavedAck.tsx"), failure],
      [path.join("components", "Settings", "SettingsPanel.tsx"), failure],
      [path.join("components", "Settings", "CustomRuleEditor.tsx"), failure],
      [path.join("components", "Sidebar", "FileBrowser.tsx"), failure],
      [path.join("components", "Sidebar", "UpdateAgentDialog.tsx"), warning],
      [path.join("components", "Plugins", "PluginUpdateSection.tsx"), failure],
      [path.join("components", "Plugins", "PluginUpdateSection.tsx"), warning],
      [path.join("components", "ui", "FieldErrorMessage.tsx"), failure],
    ];
    const missing = uses.filter(([file, use]) => !use.test(sourceOf(file))).map(([f]) => f);
    expect(missing).toEqual([]);
  });
});

/**
 * A failure octagon is red and a warning triangle amber wherever it is drawn
 * (#8238, #8242, #8243). A glyph that inherits its surroundings' colour draws
 * the octagon white or black in a banner (whose text is `--text-primary`,
 * #5740) and grey in an empty state or a status line (`--text-secondary`), so
 * it reads as neutral. Every failure / warning glyph therefore takes its tone
 * one way, the shared `MEANING_TONE_CLASS`:
 *
 * - drawn as a tag, `<MEANING_ICONS.failure … />`, it carries
 *   `MEANING_TONE_CLASS.failure` (`.warning` for the triangle) itself, or
 * - it is the `icon` of a primitive that tones its icon by a prop
 *   (`TONING_PRIMITIVES`, e.g. `<EmptyState tone="failure" icon={…} />`), or
 * - drawn through a variable (`const Icon = MEANING_ICONS.failure`), its file
 *   names `MEANING_TONE_CLASS` or is listed in `TONED_INDIRECTLY` with the
 *   class rule that tones it.
 */
const MEANING_GLYPH_TAG = /<MEANING_ICONS\.(failure|warning)\b[^>]*>/g;
const MEANING_GLYPH_REF = /MEANING_ICONS\.(failure|warning)\b/g;
type ToneMeaning = keyof typeof MEANING_TONE_CLASS;

/**
 * Primitives that tone the glyph passed as their `icon`, and the prop value
 * that does it for each meaning. A pane notice tones its icon by `iconTone`
 * when set, else by `tone`.
 */
const TONING_PRIMITIVES: Record<string, (openTag: string, meaning: ToneMeaning) => boolean> = {
  EmptyState: (tag, meaning) => new RegExp(`\\btone="${meaning}"`).test(tag),
  PaneNotice: (tag, meaning) => {
    const want = meaning === "failure" ? "error" : "warning";
    const iconTone = /\biconTone="([^"]*)"/.exec(tag)?.[1];
    return (iconTone ?? /\btone="([^"]*)"/.exec(tag)?.[1]) === want;
  },
  BottomBanner: (tag, meaning) =>
    new RegExp(`\\btone="${meaning === "failure" ? "error" : "warning"}"`).test(tag),
};

/**
 * Files that draw a failure / warning glyph through a variable (a status map,
 * a tone switch) and tone it with a class rule of their own, keyed to that
 * rule so a reader can check it.
 */
const TONED_INDIRECTLY: Record<string, string> = {
  [path.join("components", "Sidebar", "ConnectionErrorDialog.tsx")]:
    ".connection-error-dialog__icon",
  [path.join("components", "Sidebar", "ConnectionPathDialog.tsx")]:
    ".connection-path-dialog__status--failed",
  [path.join("components", "ui", "ConfirmDialog.tsx")]: ".ui-confirm__title-icon--danger / --warn",
  [path.join("components", "ui", "InlineStatus.tsx")]:
    '.ui-inline-status[data-kind="warning" | "error"] .ui-inline-status__icon',
  [path.join("components", "ui", "Toast", "NotificationHistory.tsx")]:
    ".th-notification-history__row--error .th-notification-history__icon",
  [path.join("components", "ui", "Toast", "ToastProvider.tsx")]: "the toast's kind",
  [path.join("components", "Settings", "PluginCatalogEntryCard.tsx")]:
    ".ui-badge--warning .ui-badge__icon (COMPAT_BADGE_TONE)",
  [path.join("components", "Terminal", "AgentSetupTabStrip.tsx")]: "the strip row's tone",
  [path.join("components", "Terminal", "tabStatusIcons.ts")]: "the tab status's tone",
  // The setup outcome's icon, drawn by the strip and the tab mark (#8282),
  // toned by SETUP_OUTCOME_TONES / the tab status's tone.
  [path.join("components", "Terminal", "agentSetupOutcomeIcons.ts")]: "SETUP_OUTCOME_TONES",
  // A run's outcome on its row, a missed schedule's row and the Last line (#8585).
  [path.join("components", "AutomationSidebar", "RunOutcomeIcon.tsx")]:
    ".automation-history__outcome-icon[data-tone]",
};

/** The opening tag of the JSX element that starts at `start` (`<Name …>`), braces and quotes respected. */
function openingTag(text: string, start: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") {
      if (depth === 0 || c === "`") quote = c;
    } else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/** Whether the glyph tag at `index` is the `icon` of a primitive that tones it for `meaning`. */
function tonedByPrimitive(text: string, index: number, meaning: ToneMeaning): boolean {
  const before = text.slice(0, index);
  if (!/\bicon=\{\s*$/.test(before)) return false;
  const owner = [...before.matchAll(/<([A-Z][\w.]*)/g)].pop();
  if (!owner) return false;
  const tones = TONING_PRIMITIVES[owner[1]];
  return Boolean(tones?.(openingTag(text, owner.index), meaning));
}

/** Every failure / warning glyph tag that carries no tone: `file:line meaning`. */
function untonedGlyphTags(): string[] {
  return SOURCES.filter(({ file }) => file.endsWith(".tsx")).flatMap(({ file }) => {
    const text = sourceOf(file);
    return [...text.matchAll(MEANING_GLYPH_TAG)].flatMap((m) => {
      const meaning = m[1] as ToneMeaning;
      if (m[0].includes(`MEANING_TONE_CLASS.${meaning}`)) return [];
      if (tonedByPrimitive(text, m.index, meaning)) return [];
      const line = text.slice(0, m.index).split("\n").length;
      return [`${file}:${line} ${meaning}`];
    });
  });
}

/** Files that name a failure / warning glyph other than as a tag (a variable, a map entry). */
function indirectGlyphFiles(): string[] {
  return SOURCES.filter(({ file }) => file !== MEANING_MAP)
    .filter(({ file }) => {
      const text = sourceOf(file).replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
      return [...text.matchAll(MEANING_GLYPH_REF)].some((m) => text[m.index - 1] !== "<");
    })
    .map(({ file }) => file);
}

describe("a failure / warning glyph carries its meaning's tone everywhere (#8238, #8242)", () => {
  it("finds the glyphs: banners, empty states and status lines", () => {
    const text = (file: string) => sourceOf(path.join("components", ...file.split("/")));
    const count = SOURCES.filter(({ file }) => file.endsWith(".tsx")).reduce(
      (n, { file }) => n + [...sourceOf(file).matchAll(MEANING_GLYPH_TAG)].length,
      0
    );
    expect(count).toBeGreaterThan(40);
    expect(text("FileEditor/SaveErrorBanner.tsx")).toMatch(MEANING_GLYPH_TAG);
    // A network failure draws the toned octagon on the shared notice (#8338).
    expect(text("NetworkTools/NetworkFailureNotice.tsx")).toMatch(
      /<MEANING_ICONS\.failure\s+className=\{MEANING_TONE_CLASS\.failure\}/
    );
    expect(text("NetworkTools/NetworkFailureNotice.tsx")).toMatch(/<PaneNotice\b/);
    // Every network failure renders through that one notice (#8348): a tool's
    // run failure, the HTTP monitor's error, a past run's error and the
    // unknown-tool fallback. No bespoke error banner is left. A past run's
    // error is the tool panel's own notice (#8435), which renders through it.
    expect(text("NetworkTools/NetworkRunDetailDialog.tsx")).toMatch(/<NetworkToolError\b/);
    expect(text("NetworkTools/NetworkRunDetailDialog.tsx")).not.toMatch(/network-panel__error/);
    for (const file of [
      "NetworkTools/NetworkToolError.tsx",
      "NetworkTools/HttpMonitorFailure.tsx",
      "NetworkTools/NetworkDiagnosticPanel.tsx",
    ]) {
      expect(text(file)).toMatch(/<NetworkFailureNotice\b/);
      expect(text(file)).not.toMatch(/network-panel__error/);
    }
    expect(text("Sidebar/FileBrowser.tsx")).toMatch(/<EmptyState\s+tone="failure"/);
    // The folder picker renders the file browser's listing-error block (#8479).
    expect(text("RemoteDesktop/RemoteDesktopUploadFolderDialog.tsx")).toMatch(
      /<FileListingError\b/
    );
  });

  it("tones every glyph tag with MEANING_TONE_CLASS or a toning primitive", () => {
    // <MEANING_ICONS.failure className={MEANING_TONE_CLASS.failure} />, or
    // <EmptyState tone="failure" icon={<MEANING_ICONS.failure />} />.
    expect(untonedGlyphTags()).toEqual([]);
  });

  it("flags an untoned glyph in an empty state, a status line and a mistoned primitive", () => {
    const sample = [
      '<EmptyState variant="panel" icon={<MEANING_ICONS.failure size={16} />} />',
      '<EmptyState tone="warning" icon={<MEANING_ICONS.failure size={16} />} />',
      '<div className="x__status"><MEANING_ICONS.failure aria-hidden /></div>',
      '<PaneNotice tone="error" iconTone="neutral" icon={<MEANING_ICONS.failure />} />',
    ].join("\n");
    const flagged = [...sample.matchAll(MEANING_GLYPH_TAG)].filter(
      (m) =>
        !m[0].includes(`MEANING_TONE_CLASS.${m[1]}`) &&
        !tonedByPrimitive(sample, m.index, m[1] as ToneMeaning)
    );
    expect(flagged).toHaveLength(4);
    const toned = '<EmptyState\n  tone="failure"\n  icon={<MEANING_ICONS.failure size={16} />}\n/>';
    const m = [...toned.matchAll(MEANING_GLYPH_TAG)][0];
    expect(tonedByPrimitive(toned, m.index, "failure")).toBe(true);
  });

  it("tones every glyph drawn through a variable", () => {
    const untoned = indirectGlyphFiles().filter(
      (file) => !(file in TONED_INDIRECTLY) && !sourceOf(file).includes("MEANING_TONE_CLASS")
    );
    // Give the drawn element className={MEANING_TONE_CLASS.<meaning>}.
    expect(untoned).toEqual([]);
  });

  it("keeps the indirect list honest", () => {
    const indirect = new Set(indirectGlyphFiles());
    const stale = Object.keys(TONED_INDIRECTLY).filter((file) => !indirect.has(file));
    expect(stale).toEqual([]);
  });

  it("names a tone class for the failure and the warning glyph", () => {
    expect(MEANING_TONE_CLASS).toEqual({
      failure: "ui-meaning-tone--failure",
      warning: "ui-meaning-tone--warning",
    });
  });
});

/**
 * Stopping had the Blocked "no" sign (#8245): Abort, Stop reconnecting and
 * Cancel transfer drew `Ban`, and so did "Connection aborted", a stopped
 * workflow run (in amber, pixel-identical to a Blocked mark) and "Agent setup
 * cancelled"; an agent's Abort drew the crossed circle and a stopped
 * automation run the stop circle. Stopping now has one glyph, the small
 * solid square of `StopIcon` (#9056) as `MEANING_ICONS.stop`, in a neutral tone. The "no"
 * sign means only "held back until you change something": a surface draws it
 * as `BLOCKED_GLYPH`, never by importing `Ban`.
 */
const BLOCKED_GLYPH_MAP = path.join("components", "Sidebar", "wordMark.ts");
/** Besides the Blocked map: the colour picker's "no colour" swatch, a picker convention. */
const BAN_ALLOWED = [
  BLOCKED_GLYPH_MAP,
  path.join("components", "ConnectionEditor", "IconColorField.tsx"),
];
/** The stop circle stays only for a tab whose process exited by itself, no stop. */
const STOP_CIRCLE_ALLOWED = [path.join("components", "Terminal", "tabStatusIcons.ts")];
const importsGlyph = (imports: string[], glyph: unknown) =>
  imports.some((n) => LUCIDE[n] === glyph);

describe("stopping has one glyph, apart from Blocked (#8245)", () => {
  it("stop is the one Stop icon, not a failure, a warning or the Blocked sign", () => {
    expect(MEANING_ICONS.stop).toBe(StopIcon);
    expect([MEANING_ICONS.failure, MEANING_ICONS.warning, BLOCKED_GLYPH]).not.toContain(
      MEANING_ICONS.stop
    );
    expect(BLOCKED_GLYPH).toBe(lucide.Ban);
  });

  it("only the Blocked map (and the no-colour swatch) imports the no sign", () => {
    const offenders = SOURCES.filter(
      ({ file, imports }) => !BAN_ALLOWED.includes(file) && importsGlyph(imports, lucide.Ban)
    ).map(({ file }) => file);
    // A held-back state draws BLOCKED_GLYPH; a stop draws MEANING_ICONS.stop.
    expect(offenders).toEqual([]);
  });

  it("no stop or stopped state draws the stop circle", () => {
    const offenders = SOURCES.filter(
      ({ file, imports }) =>
        !STOP_CIRCLE_ALLOWED.includes(file) && importsGlyph(imports, lucide.CircleStop)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("keeps the no-sign and stop-circle allowlists honest", () => {
    const stale = [
      ...BAN_ALLOWED.filter(
        (f) => !importsGlyph(SOURCES.find((s) => s.file === f)?.imports ?? [], lucide.Ban)
      ),
      ...STOP_CIRCLE_ALLOWED.filter(
        (f) => !importsGlyph(SOURCES.find((s) => s.file === f)?.imports ?? [], lucide.CircleStop)
      ),
    ];
    expect(stale).toEqual([]);
  });

  it("draws every abort, stop and stopped state from the meaning map", () => {
    const stop = /MEANING_ICONS\.stop\b/;
    const uses: [string, RegExp][] = [
      [path.join("components", "ui", "ConnectProgress.tsx"), /neutral:\s*<MEANING_ICONS\.stop\b/],
      [path.join("components", "Terminal", "TerminalConnectionOverlay.tsx"), stop],
      [path.join("components", "RemoteDesktop", "RemoteDesktopOverlay.tsx"), stop],
      [path.join("components", "RemoteDesktop", "RemoteDesktopFirstFrameOverlay.tsx"), stop],
      [path.join("components", "Terminal", "FileBrowserTab.tsx"), stop],
      // The agent header's row action and menu read one table (#8257).
      [path.join("components", "Sidebar", "AgentNode", "agentRowAction.ts"), stop],
      // A cancelled setup's strip and tab mark read one table (#8282).
      [
        path.join("components", "Terminal", "agentSetupOutcomeIcons.ts"),
        /cancelled:\s*MEANING_ICONS\.stop\b/,
      ],
      [path.join("components", "Terminal", "QuitWindowGroups.tsx"), stop],
      // Cancelling a transfer stops it (#8316).
      [
        path.join("components", "TransferQueue", "TransferControls.tsx"),
        /data-testid="transfer-cancel"\s*icon=\{<MEANING_ICONS\.stop\b/,
      ],
      // A cancelled row's status and the panel's Cancel all (#8393).
      [
        path.join("components", "TransferQueue", "TransferEntry.tsx"),
        /state === "cancelled"\) \{\s*return \(\s*<MEANING_ICONS\.stop\b/,
      ],
      [
        // The shared bulk controls' Cancel all (#9651).
        path.join("components", "TransferQueue", "TransferBulkControls.tsx"),
        /icon=\{<MEANING_ICONS\.stop size=\{ICON_SIZE\.sm\} \/>\}\s*data-testid=\{`\$\{testIdBase\}-cancel-all`\}/,
      ],
      // A stopped run's output panel draws the History's outcome mark, by its
      // neutral tone (#8584, #8585).
      [path.join("components", "AutomationSidebar", "runStateGlyph.tsx"), /cancelled:\s*"neutral"/],
      [
        // A cancelled run's outcome mark, by its neutral tone (#8585).
        path.join("components", "AutomationSidebar", "RunOutcomeIcon.tsx"),
        /default:\s*return MEANING_ICONS\.stop\b/,
      ],
    ];
    const missing = uses.filter(([file, use]) => !use.test(sourceOf(file))).map(([f]) => f);
    expect(missing).toEqual([]);
  });

  it("gives a stopped state a neutral tone, never the Blocked amber", () => {
    const workflowCss = sourceOf(
      path.join("components", "WorkflowSidebar", "WorkflowRunOutput.css")
    );
    const cancelledRules = [
      ...workflowCss.matchAll(/\.workflow-run-output--cancelled[^{]*\{([^}]*)\}/g),
    ].map((m) => m[1]);
    expect(cancelledRules.length).toBeGreaterThan(0);
    expect(cancelledRules.filter((rule) => /--color-warning/.test(rule))).toEqual([]);
    expect(sourceOf(path.join("components", "AutomationSidebar", "historyFormat.ts"))).toMatch(
      /case "cancelled":\s*return "neutral";/
    );
    expect(sourceOf(path.join("components", "Terminal", "AgentSetupTabStrip.tsx"))).toMatch(
      /cancelled:\s*"neutral"/
    );
    // A cancelled transfer's bar (#8316): the user stopped it, nothing failed.
    expect(sourceOf(path.join("components", "TransferQueue", "TransferEntry.tsx"))).toMatch(
      /cancelled:\s*"neutral"/
    );
  });
});

/**
 * Connect had two glyphs (#8266): the play triangle on a connection's row and
 * menu, the plug on an offline agent's row, its menu and the agent setup tab.
 * Every surface that offers Connect now draws `MEANING_ICONS.connect`. The
 * triangle also means Run / Start elsewhere (an automation, a tool, a
 * service), so it is not reserved to the map; instead each Connect surface is
 * listed here and must draw it from the map, never import a glyph of its own.
 */
const CONNECT_SURFACES: [string, RegExp][] = [
  [path.join("components", "Sidebar", "ConnectMenuItems.tsx"), /<MEANING_ICONS\.connect\b/],
  [path.join("components", "Sidebar", "ConnectionList.tsx"), /<MEANING_ICONS\.connect\b/],
  [path.join("components", "Sidebar", "ConnectionRowMenuItems.tsx"), /<MEANING_ICONS\.connect\b/],
  [path.join("components", "Sidebar", "FavoriteRow.tsx"), /<MEANING_ICONS\.connect\b/],
  [
    path.join("components", "Sidebar", "AgentNode", "AgentConnectionItem.tsx"),
    /<MEANING_ICONS\.connect\b/,
  ],
  [
    path.join("components", "Sidebar", "AgentNode", "agentRowAction.ts"),
    /\bconnect:\s*\{[^}]*Icon:\s*MEANING_ICONS\.connect\b/,
  ],
  [path.join("components", "Terminal", "AgentSetupTabStrip.tsx"), /<MEANING_ICONS\.connect\b/],
  // A network tool's Run on and the agent editor's Default shell (#8518) both
  // draw the shared agent-offline notice's Connect agent.
  [path.join("components", "NetworkTools", "NetworkToolRunLocation.tsx"), /<AgentOfflineNotice\b/],
  [path.join("components", "ConnectionEditor", "AgentSettingsForm.tsx"), /<AgentOfflineNotice\b/],
  [
    path.join("components", "AgentOfflineNotice", "AgentOfflineNotice.tsx"),
    /<MEANING_ICONS\.connect\b/,
  ],
  [
    path.join("components", "RecentSessionsSidebar", "RecentSessionItem.tsx"),
    /<MEANING_ICONS\.connect\b/,
  ],
  // Quick connect… is Connect to a host you type (#8267).
  [
    path.join("components", "RecentSessionsSidebar", "RecentSessionsSidebar.tsx"),
    /<MEANING_ICONS\.connect\b/,
  ],
  [
    path.join("components", "RecentSessionsSidebar", "QuickConnectBar.tsx"),
    /<MEANING_ICONS\.connect\b/,
  ],
  // Launching a workspace opens its connections, the same deed (#8546).
  [
    path.join("components", "WorkspaceSidebar", "WorkspaceListItem.tsx"),
    /<MEANING_ICONS\.connect\b/,
  ],
];
/** Glyphs that drew Connect before #8266 or could pass for it. */
const OTHER_CONNECT_GLYPHS = new Set<unknown>([
  lucide.Play,
  lucide.Plug,
  lucide.PlugZap,
  lucide.Zap,
]);
/** The plug-and-bolt draws the connection editor's "Connection" section, not Connect. */
const PLUG_ZAP_ALLOWED = [path.join("components", "ConnectionEditor", "ConnectionEditor.tsx")];

describe("Connect has one glyph (#8266)", () => {
  it("is the play triangle, apart from the plug and the bolt", () => {
    expect(MEANING_ICONS.connect).toBe(lucide.Play);
    expect(MEANING_ICONS.keepsRunning).toBe(lucide.Plug);
    expect(MEANING_ICONS.automation).toBe(lucide.Zap);
  });

  it("draws Connect from the meaning map on every surface that offers it", () => {
    const missing = CONNECT_SURFACES.filter(([file, use]) => !use.test(sourceOf(file))).map(
      ([f]) => f
    );
    expect(missing).toEqual([]);
  });

  it("no Connect surface imports a Connect glyph of its own", () => {
    const offenders = CONNECT_SURFACES.map(([file]) => file).filter((file) =>
      (SOURCES.find((s) => s.file === file)?.imports ?? []).some((n) =>
        OTHER_CONNECT_GLYPHS.has(LUCIDE[n])
      )
    );
    // Draw it as MEANING_ICONS.connect.
    expect(offenders).toEqual([]);
  });

  it("only the connection editor's section imports the plug-and-bolt", () => {
    const offenders = SOURCES.filter(
      ({ file, imports }) =>
        !PLUG_ZAP_ALLOWED.includes(file) && imports.some((n) => LUCIDE[n] === lucide.PlugZap)
    ).map(({ file }) => file);
    // Connect draws MEANING_ICONS.connect.
    expect(offenders).toEqual([]);
    const stale = PLUG_ZAP_ALLOWED.filter(
      (f) =>
        !(SOURCES.find((s) => s.file === f)?.imports ?? []).some(
          (n) => LUCIDE[n] === lucide.PlugZap
        )
    );
    expect(stale).toEqual([]);
  });

  it("draws the background, SSH-hop and DTR marks without the plug", () => {
    const uses: [string, RegExp][] = [
      [path.join("components", "SessionRestoreDialog.tsx"), /<MEANING_ICONS\.keepsRunning\b/],
      // The shared close loss list draws the window close's rows (#9148).
      [path.join("components", "Terminal", "CloseLossList.tsx"), /<MEANING_ICONS\.keepsRunning\b/],
      [
        path.join("components", "TunnelEditor", "TunnelChainPreviewDialog.tsx"),
        /<ConnectionTypeIcon type="ssh"/,
      ],
      [path.join("services", "commandIcons.ts"), /"serial-toggle-dtr":\s*MonitorCheck\b/],
    ];
    const missing = uses.filter(([file, use]) => !use.test(sourceOf(file))).map(([, use]) => use);
    expect(missing).toEqual([]);
  });
});

/**
 * The bolt is Automations only (#8267). "Retry now" on the connect overlay
 * drew it while "Retry" beside it drew the refresh glyph; now both draw the
 * refresh glyph. Wake draws the power glyph, as Wake-on-LAN's Send and tool do.
 */
describe("Retry now is Retry, Wake is power (#8267)", () => {
  it("the connect overlay's Retry and Retry now draw the refresh glyph", () => {
    const overlay = sourceOf(path.join("components", "Terminal", "TerminalConnectionOverlay.tsx"));
    expect(overlay).toMatch(
      /retryNowBtn = [^]*?icon=\{<MEANING_ICONS\.retry\b[^]*?t\("drop\.retryNow"\)/
    );
    // The resting Retry is the shared failure row's (#8642).
    expect(overlay).toMatch(/<ConnectFailureActions[^]*?:\s*handleRetry\b/);
    const failure = sourceOf(path.join("components", "Terminal", "ConnectFailure.tsx"));
    expect(failure).toMatch(/icon=\{<MEANING_ICONS\.retry\b[^>]*\/>\}\s*onClick=\{onRetry\}/);
  });

  it("Wake draws the power glyph", () => {
    // A saved device's Wake is its shared list row's action and menu item (#9686).
    const wol = sourceOf(path.join("components", "NetworkTools", "WolPanel.tsx"));
    expect(wol).toMatch(/onWake=\{\(device\) => void handleWakeDevice\(device\)\}/);
    const row = sourceOf(path.join("components", "NetworkTools", "WolDeviceRow.tsx"));
    expect(row).toMatch(/const wake = [^]*?onWake\(device\)/);
    expect(row).toMatch(/icon=\{<Power\b[^>]*\/>\}\s*onClick=\{wake\}/);
    expect(row).toMatch(/icon=\{<Power\b[^>]*\/>\}[^]*?onSelect=\{\(\) => onWake\(device\)\}/);
  });

  it("the Automations surfaces draw the bolt from the meaning map", () => {
    const uses: [string, RegExp][] = [
      [
        path.join("components", "ActivityBar", "activityBarItems.ts"),
        /icon: MEANING_ICONS\.automation\b/,
      ],
      [
        path.join("components", "AutomationSidebar", "AutomationRow.tsx"),
        /<MEANING_ICONS\.automation\b/,
      ],
      [
        path.join("components", "CommandPalette", "PaletteOptionIcon.tsx"),
        /<MEANING_ICONS\.automation\b/,
      ],
    ];
    const missing = uses.filter(([file, use]) => !use.test(sourceOf(file))).map(([f]) => f);
    expect(missing).toEqual([]);
  });
});

/**
 * Retry drew three glyphs (#8270): the refresh glyph on the connect overlay, the
 * counter-clockwise arrow on crash screens and the file editor, the clockwise
 * arrow on monitoring, transfers, services and Open connections. Every Retry
 * now draws `MEANING_ICONS.retry`, the refresh glyph. Refresh and Reconnect
 * keep drawing that glyph (the same deed), so it is not reserved to the map;
 * instead each Retry surface is listed here, and the arrows are held to the
 * meanings `docs/design-system.md` gives them.
 */
const RETRY_SURFACES: string[] = [
  path.join("components", "CrashScreens", "RegionErrorBoundary.tsx"),
  path.join("components", "SplitView", "PanelErrorBoundary.tsx"),
  path.join("components", "FileEditor", "EditorLoadError.tsx"),
  path.join("components", "FileEditor", "SaveErrorBanner.tsx"),
  path.join("components", "OpenConnections", "OpenConnectionsModal.tsx"),
  path.join("components", "ServiceListItem", "ServiceListItem.tsx"),
  path.join("components", "StatusBar", "MonitoringStateChips.tsx"),
  path.join("components", "StatusBar", "ProcessTablePanel.tsx"),
  path.join("components", "StatusBar", "StatusBar.tsx"),
  path.join("components", "TransferQueue", "TransferControls.tsx"),
  path.join("components", "RemoteDesktop", "RemoteDesktopFiles.tsx"),
  // The file browser's listing-error Retry, shared by the transfer panes and
  // the remote desktop's folder picker (#8479).
  path.join("components", "Sidebar", "FileListingError.tsx"),
  // The plugin index load failure's Retry (#9847).
  path.join("components", "Settings", "PluginIndexLoadError.tsx"),
  path.join("components", "Terminal", "ConnectFailure.tsx"),
  path.join("components", "Terminal", "TerminalConnectionOverlay.tsx"),
  // The session-end strips' Retry is the shared ConnectFailureActions row (#8496).
  path.join("components", "Plugins", "PluginDetailPanel.tsx"),
  path.join("components", "Plugins", "PluginRow.tsx"),
];

/**
 * The files that draw the counter-clockwise arrow, each for Restart, Reset to
 * default, Reload or Run again, never Retry.
 */
const ROTATE_CCW_ALLOWED: string[] = [
  // Reload: the crashed window, a file changed on disk or too large to open.
  path.join("components", "CrashScreens", "RootCrashScreen.tsx"),
  path.join("components", "ui", "ErrorBoundary.tsx"),
  path.join("components", "FileEditor", "LargeReloadNotice.tsx"),
  path.join("components", "FileEditor", "FileConflictBanner.tsx"),
  path.join("components", "FileEditor", "CompareDialog.tsx"),
  // Run again is MEANING_ICONS.runAgain (#8585), so the meaning map imports it.
  MEANING_MAP,
  // Set up again: the agent setup's "Set up again".
  path.join("components", "Terminal", "AgentSetupTabStrip.tsx"),
  // Reset to default: settings, file types, keys, the plugin index, a layout,
  // the zoom, the terminal text and a serial line pulse.
  path.join("components", "Settings", "FileTypeSettings.tsx"),
  path.join("components", "Settings", "PluginIndexUrlOverride.tsx"),
  path.join("components", "Settings", "SettingDefaultMarker.tsx"),
  // Reset this page: a Settings page's changed settings (#8912).
  path.join("components", "Settings", "SettingsPageReset.tsx"),
  path.join("components", "WorkspaceEditor", "LayoutDesigner.tsx"),
  path.join("components", "Terminal", "SerialLineMenuItems.tsx"),
  path.join("services", "commandIcons.ts"),
  // Restart: a session, a plugin, a service, a monitor and the app update.
  path.join("components", "Settings", "NativePluginRow.tsx"),
  path.join("components", "ServiceListItem", "ServiceListItem.tsx"),
  path.join("components", "NetworkTools", "HttpMonitorEditor.tsx"),
  path.join("components", "UpdateNotification", "AppUpdateInstallActions.tsx"),
  path.join("components", "Terminal", "TerminalDisconnectOverlay.tsx"),
  // A shell that exited at once offers Restart beside Edit connection (#8753).
  path.join("components", "Terminal", "ShellStartFailedNotice.tsx"),
  // The recovery dialog offers Restart termiHub for a store unavailable until restart (#9370).
  path.join("components", "Settings", "RecoveryDialog.tsx"),
  path.join("components", "Terminal", "TerminalPluginExitOverlay.tsx"),
  path.join("components", "Terminal", "TerminalViewModeBanner.tsx"),
  path.join("components", "Terminal", "terminalTabMenuItems.tsx"),
];

/** A glyph tag `<Name` for the lucide arrows, by the names a file imports them as. */
const ARROW_GLYPHS = new Set<unknown>([lucide.RefreshCw, lucide.RotateCcw, lucide.RotateCw]);
/** Words that make a control a Retry. */
const RETRY_WORDS = /\bRetry\b|\bonRetry\b|\bhandleRetry\b|-retry\b|connectionVerb\("retry"\)/;

/** `file:line` of each arrow glyph drawn within a few lines of a Retry word. */
function arrowsOnRetry(file: string, text: string, localNames: string[]): string[] {
  if (localNames.length === 0) return [];
  const tag = new RegExp(`<(?:${localNames.join("|")})\\b`);
  const lines = text.split("\n");
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (!tag.test(line)) return;
    const near = lines.slice(Math.max(0, i - 6), i + 7).join("\n");
    if (RETRY_WORDS.test(near)) out.push(`${file}:${i + 1}`);
  });
  return out;
}

/** The names a file imports the lucide arrows as (aliases included). */
function arrowNames(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(LUCIDE_IMPORT)) {
    for (const raw of match[1].split(",")) {
      const [name, alias] = raw
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);
      if (name && ARROW_GLYPHS.has(LUCIDE[name])) names.push(alias ?? name);
    }
  }
  return names;
}

describe("Retry has one glyph (#8270)", () => {
  it("is the refresh glyph, apart from the arrows Restart and Reset draw", () => {
    expect(MEANING_ICONS.retry).toBe(lucide.RefreshCw);
    expect(MEANING_ICONS.retry).not.toBe(lucide.RotateCcw);
    expect(MEANING_ICONS.retry).not.toBe(lucide.RotateCw);
  });

  it("draws Retry from the meaning map on every surface that offers it", () => {
    const missing = RETRY_SURFACES.filter((f) => !/MEANING_ICONS\.retry\b/.test(sourceOf(f)));
    expect(missing).toEqual([]);
  });

  it("no production file draws an arrow glyph beside a Retry", () => {
    const offenders = SOURCES.flatMap(({ file }) => {
      if (file === MEANING_MAP) return [];
      const text = sourceOf(file);
      return arrowsOnRetry(file, text, arrowNames(text));
    });
    // Draw it as MEANING_ICONS.retry.
    expect(offenders).toEqual([]);
  });

  it("flags an arrow beside a Retry, and leaves a Reset alone", () => {
    const retry =
      'import { RotateCw } from "lucide-react";\n<Button icon={<RotateCw />}>Retry</Button>';
    expect(arrowsOnRetry("x.tsx", retry, arrowNames(retry))).toEqual(["x.tsx:2"]);
    const aliased =
      'import { RefreshCw as Again } from "lucide-react";\n<Button onClick={onRetry} icon={<Again />} />';
    expect(arrowsOnRetry("x.tsx", aliased, arrowNames(aliased))).toEqual(["x.tsx:2"]);
    const reset =
      'import { RotateCcw } from "lucide-react";\n<Button icon={<RotateCcw />}>Reset</Button>';
    expect(arrowsOnRetry("x.tsx", reset, arrowNames(reset))).toEqual([]);
  });

  it("no production file imports the clockwise arrow", () => {
    const offenders = SOURCES.filter(({ imports }) =>
      imports.some((n) => LUCIDE[n] === lucide.RotateCw)
    ).map(({ file }) => file);
    // Retry is MEANING_ICONS.retry; Restart is the counter-clockwise arrow.
    expect(offenders).toEqual([]);
  });

  it("only Restart, Reset, Reload and Run again surfaces import the counter-clockwise arrow", () => {
    const imports = (f: string) => SOURCES.find((s) => s.file === f)?.imports ?? [];
    const offenders = SOURCES.filter(
      ({ file, imports: names }) =>
        !ROTATE_CCW_ALLOWED.includes(file) && names.some((n) => LUCIDE[n] === lucide.RotateCcw)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
    const stale = ROTATE_CCW_ALLOWED.filter(
      (f) => !imports(f).some((n) => LUCIDE[n] === lucide.RotateCcw)
    );
    expect(stale).toEqual([]);
  });
});

/**
 * Disconnect drew two glyphs (#8274): the unplug on a terminal tab's menu, an
 * agent's menu and Open connections, the log-out arrow on a remote desktop's
 * toolbar. A remote desktop's "Session ended" drew the power glyph, while a
 * terminal draws the icon for its cause. Every Disconnect surface now draws
 * `MEANING_ICONS.disconnect`, and the remote desktop takes its session-end
 * icon from the terminal's `SESSION_END_ICONS`.
 */
const DISCONNECT_SURFACES: [string, RegExp][] = [
  [
    path.join("components", "RemoteDesktop", "RemoteDesktopToolbar.tsx"),
    /icon=\{<MEANING_ICONS\.disconnect\b[^]*?aria-label="Disconnect"/,
  ],
  [
    path.join("components", "Terminal", "terminalTabMenuItems.tsx"),
    /testId: "tab-context-disconnect"[^]*?MEANING_ICONS\.disconnect\b/,
  ],
  [
    path.join("components", "OpenConnections", "OpenConnectionsModal.tsx"),
    /icon=\{<MEANING_ICONS\.disconnect\b[^]*?oc-agent-disconnect-/,
  ],
  [
    path.join("components", "Terminal", "sessionEndIcons.ts"),
    /user:\s*MEANING_ICONS\.disconnect\b/,
  ],
  [
    path.join("components", "AutomationEditor", "stepMeta.tsx"),
    /"on-disconnect":\s*MEANING_ICONS\.disconnect\b/,
  ],
  // An agent's menu draws its Disconnect from the agent's item specs (#8522).
  [
    path.join("components", "Sidebar", "AgentNode", "agentRowAction.ts"),
    /disconnect:\s*\{[^}]*Icon:\s*MEANING_ICONS\.disconnect\b/,
  ],
  [
    path.join("components", "Sidebar", "AgentNode", "AgentHeaderMenuItems.tsx"),
    /connectedItem\("disconnect", "disconnect"/,
  ],
];
/**
 * A dropped link is not Disconnect (#8275): a remote editor's "connection
 * lost" banner and a terminal's "Session lost" draw the terminal's icon for a
 * dropped link, and a deleted connection draws `MEANING_ICONS.connectionGone`.
 */
const LOST_LINK_SURFACES: [string, RegExp][] = [
  // The editor's banner and the file browser's line (#8930) share its parts.
  [
    path.join("components", "SessionLink", "sessionLinkNotice.tsx"),
    /=\s*SESSION_END_ICONS\.link\b/,
  ],
  [path.join("components", "FileEditor", "EditorLinkBanner.tsx"), /<SessionLinkIcon\b/],
  // The file browser and the transfer view's remote pane (#8938) show the
  // shared line, which draws it.
  [path.join("components", "SessionLink", "sessionLinkNotice.tsx"), /<SessionLinkIcon\b/],
  [path.join("components", "Sidebar", "FileBrowser.tsx"), /<SessionLinkLine\b/],
  [path.join("components", "TransferView", "TransferPane.tsx"), /<SessionLinkLine\b/],
  [
    path.join("components", "Terminal", "TerminalDisconnectOverlay.tsx"),
    /SessionLostIcon\s*=\s*SESSION_END_ICONS\.link\b/,
  ],
  // An ended tab with no known cause is read as a dropped link, as its notice
  // reads it (#8279): the unplug is drawn only for the user's own Disconnect.
  [
    path.join("components", "Terminal", "tabStatusIcons.ts"),
    /disconnected:\s*SESSION_END_ICONS\.link\b/,
  ],
];
const CONNECTION_GONE_SURFACES: [string, RegExp][] = [
  [
    path.join("components", "Automations", "DeletedConnections.tsx"),
    /<MEANING_ICONS\.connectionGone\b/,
  ],
  [path.join("components", "Schedules", "ScheduleRow.tsx"), /<MEANING_ICONS\.connectionGone\b/],
];
const importsOf = (f: string) => SOURCES.find((s) => s.file === f)?.imports ?? [];
const fileImportsGlyph = (f: string, glyph: unknown) => importsGlyph(importsOf(f), glyph);

describe("Disconnect has one glyph (#8274)", () => {
  it("is the unplug, apart from the log-out arrow and the power glyph", () => {
    expect(MEANING_ICONS.disconnect).toBe(lucide.Unplug);
    expect(MEANING_ICONS.disconnect).not.toBe(lucide.LogOut);
    expect(MEANING_ICONS.disconnect).not.toBe(lucide.Power);
  });

  it("draws Disconnect from the meaning map on every surface that offers it", () => {
    const missing = DISCONNECT_SURFACES.filter(([file, use]) => !use.test(sourceOf(file))).map(
      ([f]) => f
    );
    expect(missing).toEqual([]);
  });

  it("no Disconnect surface imports a glyph of its own", () => {
    const offenders = DISCONNECT_SURFACES.map(([file]) => file).filter((file) =>
      [lucide.Unplug, lucide.LogOut].some((g) => fileImportsGlyph(file, g))
    );
    expect(offenders).toEqual([]);
  });

  it("no production file imports the log-out arrow", () => {
    const offenders = SOURCES.filter(({ imports }) =>
      imports.some((n) => LUCIDE[n] === lucide.LogOut)
    ).map(({ file }) => file);
    // Disconnect is MEANING_ICONS.disconnect.
    expect(offenders).toEqual([]);
  });

  it("a lost link, a lost session and a deleted connection draw their own glyph", () => {
    const missing = [...LOST_LINK_SURFACES, ...CONNECTION_GONE_SURFACES]
      .filter(([file, use]) => !use.test(sourceOf(file)))
      .map(([f]) => f);
    expect(missing).toEqual([]);
    expect(SESSION_END_ICONS.link).not.toBe(MEANING_ICONS.disconnect);
  });

  it("a remote desktop's Session ended takes the terminal's session-end icon, never power", () => {
    const overlay = path.join("components", "RemoteDesktop", "RemoteDesktopOverlay.tsx");
    expect(sourceOf(overlay)).toMatch(/SESSION_END_ICONS\[endKind\]/);
    expect(fileImportsGlyph(overlay, lucide.Power)).toBe(false);
  });
});

/**
 * An ended session drew the unplug on its tab and in the agent's list for
 * every cause, and a remote desktop's lost link the failure octagon (#8279).
 * Every surface that shows how a session ended now picks its icon by the one
 * cause-to-kind map (`sessionEndKindOf`) from `SESSION_END_ICONS`, so the tab
 * mark, the agent's group label, the terminal's notice and the remote
 * desktop's hero cannot diverge per cause (`sessionEndIcons.guard.test.tsx`
 * renders each of them per cause).
 */
const SESSION_END_SURFACES: [string, RegExp][] = [
  [path.join("components", "Terminal", "TabStatusMark.tsx"), /sessionEndMarkIcon\(end\)/],
  [
    path.join("components", "Sidebar", "AgentNode", "AgentSectionLabel.tsx"),
    /sessionEndMarkIcon\(endKind\)/,
  ],
  [
    path.join("components", "Terminal", "TerminalDisconnectOverlay.tsx"),
    /SESSION_END_ICONS\[notice\.kind\]/,
  ],
  [
    path.join("components", "RemoteDesktop", "RemoteDesktopOverlay.tsx"),
    /sessionEndKindOf\(graphicalEndCause\(state\)\)/,
  ],
  [path.join("utils", "tabStatus.ts"), /sessionEndKindOf\(cause\)/],
];

describe("an ended session draws its cause's icon everywhere (#8279)", () => {
  it("takes the icon from the one cause-to-kind map on every surface", () => {
    const missing = SESSION_END_SURFACES.filter(([file, use]) => !use.test(sourceOf(file))).map(
      ([f]) => f
    );
    expect(missing).toEqual([]);
  });

  it("no ended-session surface draws the failure octagon or the unplug itself", () => {
    // The terminal's notice draws the octagon for a failed connect, not an end.
    const terminalNotice = path.join("components", "Terminal", "TerminalDisconnectOverlay.tsx");
    const offenders = SESSION_END_SURFACES.map(([file]) => file)
      .filter((file) => file !== terminalNotice)
      .filter((file) =>
        /<MEANING_ICONS\.(failure|disconnect)\b|MEANING_ICONS\.disconnect\b/.test(sourceOf(file))
      );
    expect(offenders).toEqual([]);
  });
});

/**
 * The status bar's agents chip drew the file browser's hard drive (#8274). An
 * agent is the server glyph; the chip and the agent's sidebar row draw it from
 * the type-icon map, as `<ConnectionTypeIcon type="remote" />`.
 */
describe("an agent draws its glyph from the type-icon map (#8274)", () => {
  const AGENT_GLYPH_SURFACES = [
    path.join("components", "StatusBar", "StatusBar.tsx"),
    path.join("components", "Sidebar", "AgentNode", "AgentHeader.tsx"),
  ];

  it("the agents chip and the agent row draw the agent type glyph", () => {
    const missing = AGENT_GLYPH_SURFACES.filter(
      (f) => !/<ConnectionTypeIcon type="remote"/.test(sourceOf(f))
    );
    expect(missing).toEqual([]);
    expect(getConnectionTypeIconInfo("remote").component).toBe(lucide.Server);
  });

  it("neither imports the server or the hard drive glyph itself", () => {
    const offenders = AGENT_GLYPH_SURFACES.filter((f) =>
      [lucide.Server, lucide.HardDrive].some((g) => fileImportsGlyph(f, g))
    );
    expect(offenders).toEqual([]);
  });
});

/**
 * A remote desktop drew lucide's monitor for its session (#8280) while its tab
 * and sidebar row drew the type glyph (RDP the laptop, VNC screen-share). The
 * monitor means "this computer" (the tunnel editor's endpoints, the file
 * browser's local host), so no remote desktop surface imports it: the connect
 * and first-frame heroes, the toolbar's host and the status-bar item draw the
 * connection's type glyph from the type-icon map, as the terminal does.
 */
describe("a remote desktop draws its type glyph, never the monitor (#8280)", () => {
  const RD_DIR = path.join("components", "RemoteDesktop");
  const STATUS_BAR = path.join("components", "StatusBar", "StatusBar.tsx");
  const TYPE_GLYPH_SURFACES: [string, RegExp][] = [
    [
      path.join(RD_DIR, "RemoteDesktopOverlay.tsx"),
      /typeIcon:\s*<ConnectTypeIcon type=\{protocol\}/,
    ],
    [
      path.join(RD_DIR, "RemoteDesktopFirstFrameOverlay.tsx"),
      /typeIcon:\s*<ConnectTypeIcon type=\{protocol\}/,
    ],
    [path.join(RD_DIR, "RemoteDesktopToolbar.tsx"), /<ConnectionTypeIcon\s+type=\{protocol\}/],
    [STATUS_BAR, /<ConnectionTypeIcon\s+type=\{activeTab\.config\.type\}/],
  ];

  it("RDP and VNC have their own type glyphs, neither the monitor", () => {
    expect(getConnectionTypeIconInfo("rdp").component).toBe(lucide.Laptop);
    expect(getConnectionTypeIconInfo("vnc").component).toBe(lucide.ScreenShare);
  });

  it("the heroes, the toolbar and the status-bar item draw the type glyph", () => {
    const missing = TYPE_GLYPH_SURFACES.filter(([file, use]) => !use.test(sourceOf(file))).map(
      ([f]) => f
    );
    expect(missing).toEqual([]);
  });

  it("no remote desktop surface imports the monitor", () => {
    const rdFiles = SOURCES.map((s) => s.file).filter((f) => f.startsWith(RD_DIR + path.sep));
    expect(rdFiles.length).toBeGreaterThan(0);
    const offenders = [...rdFiles, STATUS_BAR].filter((f) => fileImportsGlyph(f, lucide.Monitor));
    expect(offenders).toEqual([]);
  });
});

/**
 * A plugin crash strip drew the crossed monitor (#8286), the glyph that in a
 * terminal pane means "taken over by another termiHub" (the evicted hero and
 * its tab's mark). A crash is a failure: the strip draws the failure octagon,
 * its tab the failed mark, and Settings ▸ Plugins a Crashed plugin's banner
 * the same octagon. The crossed monitor keeps its "taken over" meaning and
 * the two documented "this computer" uses: an X11 forwarding chip that
 * failed (no display on this computer) and a plugin "Not available for this
 * computer".
 */
const MONITOR_X_ALLOWED = [
  path.join("components", "Terminal", "TerminalEvictedOverlay.tsx"),
  path.join("components", "Terminal", "tabStatusIcons.ts"),
  path.join("components", "OpenConnections", "X11ForwardingChip.tsx"),
  path.join("components", "Plugins", "PluginInstallDialog.tsx"),
];

describe("a plugin crash draws the failure octagon, not the taken-over monitor (#8286)", () => {
  it("only the taken-over and this-computer surfaces import the crossed monitor", () => {
    const offenders = SOURCES.filter(
      (s) => fileImportsGlyph(s.file, lucide.MonitorX) && !MONITOR_X_ALLOWED.includes(s.file)
    ).map((s) => s.file);
    expect(offenders).toEqual([]);
  });

  it("the crossed monitor is the taken-over tab mark, not the failed one", () => {
    expect(STATUS_ICON.evicted).toBe(lucide.MonitorX);
    expect(STATUS_ICON.failed).toBe(MEANING_ICONS.failure);
  });

  it("the plugin crash strip draws the toned failure octagon", () => {
    const strip = sourceOf(path.join("components", "Terminal", "TerminalPluginExitOverlay.tsx"));
    expect(strip).toMatch(
      /<MEANING_ICONS\.failure\b[^>]*className=\{MEANING_TONE_CLASS\.failure\}/
    );
    expect(
      fileImportsGlyph(
        path.join("components", "Terminal", "TerminalPluginExitOverlay.tsx"),
        lucide.MonitorX
      )
    ).toBe(false);
  });

  it("a tab whose plugin crashed shows the failed mark, the octagon", () => {
    const maps: TabStatusMaps = {
      terminalConnecting: {},
      terminalReconnectingTabs: {},
      terminalSpawnErrors: {},
      terminalDisconnectErrors: {},
      // The plugin's exit ends the session, so the tab is exited too.
      terminalExitedTabs: { tab: true },
      terminalPluginExits: { tab: "crashed" },
    };
    expect(STATUS_ICON[deriveTabStatus(maps, "tab")]).toBe(MEANING_ICONS.failure);
  });

  it("Settings ▸ Plugins draws a Crashed plugin with the failure octagon, in red", () => {
    const mark = pluginStateMark("disabled", {
      crashed: true,
      reason: "Switched off after 3 crashes",
    });
    expect(mark?.kind).toBe("crashed");
    expect(mark?.mark.tone).toBe("error");
    expect(mark?.glyph?.type).toBe(MEANING_ICONS.failure);
  });
});

/**
 * Transfers follow the meaning map (#8310, #8316): a failed row's status and a
 * failed count in every transfer summary (the panel header, the status-bar
 * item, the file browser's line) draw the failure octagon in the failure tone,
 * and the transfer controls never draw the X that means Close or Dismiss.
 */
describe("transfers draw failure and stop from the meaning map (#8310, #8316)", () => {
  const transferFile = (name: string) => path.join("components", "TransferQueue", name);
  const tonedFailure = /<MEANING_ICONS\.failure\b[^>]*className=\{MEANING_TONE_CLASS\.failure\}/;

  it("a failed row's status and a summary's failed count draw the toned failure glyph", () => {
    expect(sourceOf(transferFile("TransferEntry.tsx"))).toMatch(tonedFailure);
    expect(sourceOf(transferFile("TransferSummaryParts.tsx"))).toMatch(tonedFailure);
  });

  it("every transfer summary draws its counts through the one summary component", () => {
    for (const file of [
      "TransferQueue.tsx",
      "TransferQueueIndicator.tsx",
      "TransferSummaryChip.tsx",
    ]) {
      expect(sourceOf(transferFile(file))).toMatch(/<TransferSummaryParts\b/);
    }
  });

  it("no transfer control draws the X", () => {
    const xFiles = SOURCES.filter(
      ({ file, imports }) =>
        file.startsWith(path.join("components", "TransferQueue")) && importsGlyph(imports, lucide.X)
    ).map(({ file }) => file);
    expect(xFiles).toEqual([]);
  });
});

/**
 * The remote desktop toolbar (#8477): its keyboard chip and Send Ctrl+Alt+Del
 * sat side by side with one keyboard glyph, though they mean different things.
 */
describe("Send Ctrl+Alt+Del has its own glyph (#8477)", () => {
  const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
  const toolbar = path.join("components", "RemoteDesktop", "RemoteDesktopToolbar.tsx");

  it("is not the keyboard", () => {
    expect(MEANING_ICONS.ctrlAltDel).not.toBe(LUCIDE.Keyboard);
  });

  it("the toolbar draws it from the meaning map and leaves the keyboard to the chip", () => {
    const text = read(toolbar);
    expect(text).toContain("MEANING_ICONS.ctrlAltDel");
    expect(lucideImports(text)).not.toContain("Keyboard");
  });
});

/**
 * Run again drew Connect's play triangle in the History details and a run
 * row's menu (#8585), while a past network-tool run's Re-run drew the
 * counter-clockwise arrow. Every Run again now draws `MEANING_ICONS.runAgain`.
 */
const RUN_AGAIN_SURFACES: string[] = [
  path.join("components", "AutomationSidebar", "HistoryRunDetails.tsx"),
  path.join("components", "AutomationSidebar", "HistoryRunMenuItems.tsx"),
  path.join("components", "NetworkTools", "NetworkRunDetailDialog.tsx"),
  // A past run's row and its menu (#9687).
  path.join("components", "NetworkTools", "NetworkToolHistoryRow.tsx"),
];

describe("Run again has one glyph (#8585)", () => {
  it("is the counter-clockwise arrow, not Connect's triangle nor Retry's arrows", () => {
    expect(MEANING_ICONS.runAgain).toBe(lucide.RotateCcw);
    expect(MEANING_ICONS.runAgain).not.toBe(MEANING_ICONS.connect);
    expect(MEANING_ICONS.runAgain).not.toBe(MEANING_ICONS.retry);
  });

  it("draws Run again from the meaning map on every surface that offers it", () => {
    const missing = RUN_AGAIN_SURFACES.filter(
      (f) => !/<MEANING_ICONS\.runAgain\b/.test(sourceOf(f))
    );
    expect(missing).toEqual([]);
  });

  it("no Run again surface imports the play triangle or the arrow itself", () => {
    const offenders = RUN_AGAIN_SURFACES.filter((file) =>
      (SOURCES.find((s) => s.file === file)?.imports ?? []).some(
        (n) => LUCIDE[n] === lucide.Play || LUCIDE[n] === lucide.RotateCcw
      )
    );
    // Draw it as MEANING_ICONS.runAgain.
    expect(offenders).toEqual([]);
  });
});

/**
 * A run summary drew a colour-only dot beside rows that draw the meaning marks
 * (#8585): the Schedules' "1 failed, 1 not run", the closed History's "Last: …"
 * and a missed schedule's History row. Each now draws its rows' glyph.
 */
describe("a run summary draws its rows' mark, never a dot (#8585)", () => {
  const historyFile = (name: string) => path.join("components", "AutomationSidebar", name);

  it("picks one glyph per outcome, by its shape", () => {
    expect(runOutcomeGlyph("success")).toBe(lucide.CheckCircle2);
    expect(runOutcomeGlyph("error")).toBe(MEANING_ICONS.failure);
    expect(runOutcomeGlyph("warning")).toBe(MEANING_ICONS.warning);
    expect(runOutcomeGlyph("neutral")).toBe(MEANING_ICONS.stop);
  });

  it("the History's run rows, gap rows and Last line draw the one outcome mark", () => {
    const missing = ["HistoryRunRow.tsx", "HistoryGapRow.tsx", "HistorySection.tsx"].filter(
      (f) => !/<RunOutcomeIcon\b/.test(sourceOf(historyFile(f)))
    );
    expect(missing).toEqual([]);
  });

  it("a network tool's history rows draw the same outcome mark (#9716)", () => {
    const row = sourceOf(path.join("components", "NetworkTools", "NetworkToolHistoryRow.tsx"));
    expect(row).toMatch(/<RunOutcomeIcon\b/);
    expect(row).not.toMatch(/<RunStatusBadge\b/);
  });

  it("the Schedules' trouble line draws the toned failure and warning glyphs", () => {
    const text = sourceOf(path.join("components", "Schedules", "SchedulesSection.tsx"));
    expect(text).toMatch(/failureGlyph\(MEANING_TONE_CLASS\.failure\)/);
    expect(text).toMatch(/warningGlyph\(MEANING_TONE_CLASS\.warning\)/);
  });

  it("no run summary draws a status dot", () => {
    const offenders = [
      path.join("components", "Schedules", "SchedulesSection.tsx"),
      historyFile("HistorySection.tsx"),
      historyFile("HistoryGapRow.tsx"),
    ].filter((f) => /<StatusDot\b/.test(sourceOf(f)));
    expect(offenders).toEqual([]);
  });
});

/**
 * A service's Activity said Error with a red dot alone, in its state line and in
 * each Error line of "What happened", while its row and its tab drew the crossed
 * octagon (#8788). Its other next steps were plain words after the reason; they
 * now carry the icon the row's menu gives each step, from the one map.
 */
describe("a service's Activity draws a failure as its row does (#8788)", () => {
  const activity = () =>
    sourceOf(path.join("components", "ServiceActivity", "ServiceActivity.tsx"));

  it("draws the toned failure glyph for Error, in the state line and in each event", () => {
    const text = activity();
    expect(text.match(/failureGlyph\(MEANING_TONE_CLASS\.failure\)/g) ?? []).toHaveLength(2);
    expect(text).toMatch(/model\.state === "error" \?/);
    expect(text).toMatch(/line\.state === "error" \?/);
  });

  it("gives each next step its icon from the row's one step-icon map", () => {
    expect(activity()).toMatch(/<StepIcon\b/);
    const maps = productionSources().filter((file) =>
      /Record<ServiceNextStepId,\s*LucideIcon>/.test(sourceOf(file))
    );
    expect(maps).toEqual([path.join("components", "ServiceListItem", "ServiceListItem.tsx")]);
  });
});

/**
 * Stop in a menu read as a ticked check box (#9056): `StopIcon` was lucide's
 * `Square` filled in the text colour, as big as the empty box an on/off menu
 * row draws, so "Log session output" and "Stop recording" looked like two
 * check boxes, one ticked. Stop is now a small solid square (about 60% of the
 * box), and a menu row draws it in the error colour. Every Stop item draws it
 * through `MEANING_ICONS.stop` / `StopIcon`, so they change together.
 */
describe("Stop never looks like a menu check box (#9056)", () => {
  const rectOf = (markup: string) => {
    const rect = markup.match(/<rect\b[^>]*>/)?.[0] ?? "";
    const num = (attr: string) => Number(rect.match(new RegExp(`\\b${attr}="([\\d.]+)"`))?.[1]);
    return { width: num("width"), height: num("height") };
  };
  const stopMarkup = renderToStaticMarkup(createElement(MEANING_ICONS.stop, { size: 16 }));
  const checkBoxMarkup = renderToStaticMarkup(createElement(lucide.Square, { size: 16 }));

  it("is not lucide's check-box square", () => {
    expect(stopMarkup).not.toContain("lucide-square");
    expect(rectOf(stopMarkup)).not.toEqual(rectOf(checkBoxMarkup));
  });

  it("is a solid square at most 60% of the icon box, smaller than the check box", () => {
    const stop = rectOf(stopMarkup);
    expect(stop.width).toBe(stop.height);
    // The 2-unit stroke adds one unit on each side; 24 units is the icon box.
    expect((stop.width + 2) / 24).toBeLessThanOrEqual(0.6);
    expect(stop.width).toBeLessThan(rectOf(checkBoxMarkup).width);
    expect(stopMarkup).toContain('fill="currentColor"');
  });

  it("draws every Stop item from the one glyph, carrying the menu's Stop class", () => {
    expect(renderToStaticMarkup(createElement(StopIcon, { size: 16 }))).toBe(stopMarkup);
    expect(stopMarkup).toContain(STOP_ICON_CLASS);
    // A caller's class is kept beside it.
    expect(
      renderToStaticMarkup(createElement(StopIcon, { size: 16, className: "extra" }))
    ).toContain(`${STOP_ICON_CLASS} extra`);
  });

  it("takes the error colour in an enabled menu row, not the text colour", () => {
    const css = readFileSync(path.join(SRC, "components", "ui", "ui.css"), "utf8");
    expect(css).toMatch(
      new RegExp(
        String.raw`\.ui-menu__item:not\(\[data-disabled\]\) \.${STOP_ICON_CLASS}\s*\{\s*color:\s*var\(--color-error\);`
      )
    );
  });
});
