import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { dirname, join, relative, resolve, sep } from "path";
import { fileURLToPath } from "url";

/**
 * Guard (#9675, #9712): every in-dialog warning, info or refusal box draws the
 * shared `ui/Callout`. These dialogs each used to hand-build their own tinted
 * box, with its own tint, padding, title weight and icon size. No stylesheet
 * outside `components/ui/` may paint a status tint as a background, except the
 * reasoned entries in `ALLOWED_TINTS` and `PENDING`; the old per-component
 * callout classes must not come back.
 */

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The stylesheets of the dialogs whose callouts moved onto `Callout`. */
const CALLOUT_HOST_CSS = [
  "components/Sidebar/AgentSetupDialog.css",
  "components/Settings/CredentialVault.css",
  "components/Automations/RunTargetsDialog.css",
  "components/Settings/PortableModeSettings.css",
  "components/Settings/RecoveryDialog.css",
  "components/OpenConnections/XServerSetupDialog.css",
  "components/Sidebar/UpdateAgentDialog.css",
];

/** The hand-built callout classes `Callout` replaced. */
const RETIRED_CLASSES = [
  "plugin-install__banner",
  "plugin-install__native",
  "plugin-install__gate-note",
  "plugin-detail__notice",
  "plugin-detail__error",
  "agent-setup-dialog__warning",
  "agent-setup-dialog__verified",
  "credential-vault__warning",
  "run-targets__warning",
  "portable-mode__info-box",
  "portable-mode__result",
  "recovery-dialog__warning",
  "x-server-setup__error-message",
  "update-agent-dialog__warning",
  "close-window-decision__blocked",
  "close-window-decision__secrets",
  "permissions-dialog__unknown",
  "plugin-signer-change__version",
  "settings-panel__migration-result--partial",
  "settings-panel__migration-result--failed",
];

/** The files that used to define or render a retired class. */
const RETIRED_HOSTS = [
  ...CALLOUT_HOST_CSS,
  "components/Plugins/Plugins.css",
  "components/Plugins/PluginInstallDialog.tsx",
  "components/Plugins/PluginAccessDiffSection.tsx",
  "components/Plugins/PluginRefusedPaths.tsx",
  "components/Plugins/PluginDetailPanel.tsx",
  "components/Sidebar/AgentSetupArchNotice.tsx",
  "components/Sidebar/AgentSetupLocalFileNotice.tsx",
  "components/Sidebar/AgentSetupUnverifiedNotice.tsx",
  "components/Settings/SharedCredentialsSettings.tsx",
  "components/Settings/ConflictChoice.tsx",
  "components/Settings/BackupRestoreDialog.tsx",
  "components/Settings/BackupExportDialog.tsx",
  "components/Automations/RunTargetsDialog.tsx",
  "components/Settings/PortableModeSettings.tsx",
  "components/Settings/RecoveryDialog.tsx",
  "components/OpenConnections/XServerSetupContent.tsx",
  "components/Sidebar/UpdateAgentDialog.tsx",
  "components/Terminal/CloseWindowDecisionDialog.css",
  "components/Terminal/CloseWindowDecisionDialog.tsx",
  "components/Sidebar/FileBrowser.css",
  "components/Sidebar/PermissionsDialog.tsx",
  "components/Plugins/PluginSignerChangeDialog.tsx",
  "components/ConnectionEditor/ConnectionEditor.css",
  "components/ConnectionEditor/JumpHostSection.tsx",
  "components/Settings/SettingsPanel.css",
  "components/Settings/SecuritySettings.tsx",
];

/**
 * Status tints that are not a callout, and so stay. Each is `file` → the
 * selectors that may paint one, with the reason. This list must shrink and
 * never grow: a new box is a `Callout`, a pane notice a `PaneNotice`.
 */
const ALLOWED_TINTS: Record<string, { selectors: string[]; reason: string }> = {
  "components/Terminal/CloseLossList.css": {
    selectors: [".close-loss__pill--keep", ".close-loss__pill--lose"],
    reason: "a small state pill in a row, not a box",
  },
  "components/SessionRestoreDialog.css": {
    selectors: [".session-restore__tab-background"],
    reason: "the quit dialog's keep pill on a row, not a box",
  },
  "components/Plugins/Plugins.css": {
    selectors: [
      ".plugin-detail__status--success",
      ".plugin-detail__status--warning",
      ".plugin-detail__status--error",
    ],
    reason: "a plugin's state chip in the detail header, not a box",
  },
  "components/Terminal/TabBar.css": {
    selectors: [".tab__spawned-badge"],
    reason: "a badge on a tab, not a box",
  },
  "components/UnencryptedBadge/UnencryptedBadge.css": {
    selectors: [".unencrypted-badge"],
    reason: "an inline state badge, not a box",
  },
  "components/LogViewer/LogViewer.css": {
    selectors: [
      ".log-viewer__level-filter--active.log-viewer__level-filter--error",
      ".log-viewer__level-filter--active.log-viewer__level-filter--warn",
    ],
    reason: "a pressed log-level filter toggle tinted by its level",
  },
  "components/TunnelEditor/TunnelDiagram.css": {
    selectors: [".tunnel-diagram__box--failing"],
    reason: "a failing hop in the tunnel diagram, a graph node",
  },
  "components/AgentLegacyServiceStrip/AgentLegacyServiceStrip.css": {
    selectors: [".agent-legacy-service"],
    reason: "a strip under a sidebar agent row, the update strip's sibling",
  },
  "components/RemoteDesktop/RemoteDesktopBrowseRoute.css": {
    selectors: [".rd-browse-route--warn"],
    reason: "the route line atop a file browser, a pane-wide strip",
  },
  "components/RemoteDesktop/RemoteDesktopTab.css": {
    selectors: [".rd-files__route--warn"],
    reason: "the route line atop a file browser, a pane-wide strip",
  },
};

/**
 * Hand-built boxes still waiting to move onto `Callout` (#9718). Remove an
 * entry when its box moves; never add one.
 */
const PENDING: Record<string, string[]> = {
  "components/AutomationEditor/AutomationEditor.css": [
    ".automation-step__source-status--untrusted",
    ".automation-step__note--warning",
  ],
  "components/CredentialStorage/CredentialStorageChooser.css": [".credential-storage-warning"],
  "components/ExportImport/ExportPicker.css": [".export-picker__missing"],
  "components/LogViewer/LogViewer.css": [".log-viewer__cap-notice"],
  "components/NetworkTools/NetworkTools.css": [".network-panel__warning"],
  "components/PasswordPrompt/PasswordPrompt.css": [
    ".password-prompt__notice",
    ".password-prompt__unencrypted",
  ],
  "components/Recording/Recording.css": [".recording-save__secrets"],
  "components/ServiceEditor/ServiceEditor.css": [".service-editor__warning"],
  "components/Settings/KeyboardSettings.css": [".keyboard-settings__conflict"],
  "components/Settings/WorkspaceOverrideNotice.css": [".workspace-override-notice"],
  "components/Sidebar/FileBrowser.css": [".file-browser__error"],
  "components/Terminal/TerminalDisconnectOverlay.css": [".terminal-disconnect-overlay__error-box"],
  "components/TunnelEditor/TunnelChainPreviewDialog.css": [".tunnel-chain-preview__note"],
  "styles/settings-form.css": [".settings-form__notice--warning", ".settings-form__notice--info"],
};

/** A status tint: a status colour mixed into a fill, or a tint token. */
const STATUS_TINT =
  /background(?:-color)?:[^;]*(?:color-mix\(in srgb,\s*var\(--(?:color-(?:success|warning|error|info))\)|var\(--(?:bg-warning|color-error-bg)\))/;

function read(rel: string): string {
  return readFileSync(join(SRC_DIR, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Every stylesheet under `src/` outside `components/ui/`, as a `/` path. */
function allStylesheets(dir = SRC_DIR): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return allStylesheets(full);
    if (!entry.name.endsWith(".css")) return [];
    const rel = relative(SRC_DIR, full).split(sep).join("/");
    return rel.startsWith("components/ui/") ? [] : [rel];
  });
}

/** The selectors of every rule in `css` that paints a status tint. */
function tintedSelectors(css: string): string[] {
  const found: string[] = [];
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (STATUS_TINT.test(rule[2])) {
      found.push(...rule[1].split(",").map((s) => s.trim().replace(/\s+/g, " ")));
    }
  }
  return found;
}

function allowedSelectors(file: string): string[] {
  return [...(ALLOWED_TINTS[file]?.selectors ?? []), ...(PENDING[file] ?? [])];
}

describe("no stylesheet paints its own status tint (#9712)", () => {
  const sheets = allStylesheets();

  it("finds the stylesheets", () => {
    expect(sheets.length).toBeGreaterThan(50);
    expect(sheets).toContain("styles/settings-form.css");
  });

  it.each(sheets)("%s paints a status tint only where allowed", (file) => {
    const allowed = allowedSelectors(file);
    expect(tintedSelectors(read(file)).filter((s) => !allowed.includes(s))).toEqual([]);
  });

  it.each(Object.keys({ ...ALLOWED_TINTS, ...PENDING }))(
    "%s still paints every tint its allow-list names (the list only shrinks)",
    (file) => {
      const tinted = tintedSelectors(read(file));
      expect(allowedSelectors(file).filter((s) => !tinted.includes(s))).toEqual([]);
    }
  );

  it("gives every allowed tint a reason", () => {
    for (const entry of Object.values(ALLOWED_TINTS))
      expect(entry.reason.length).toBeGreaterThan(10);
  });
});

describe("the callout fill is opaque (#9712)", () => {
  it("mixes every tone's fill into --bg-secondary, never transparent", () => {
    const fills = [...read("components/ui/Callout.css").matchAll(/background:\s*([^;]+);/g)].map(
      (m) => m[1]
    );
    expect(fills.length).toBeGreaterThanOrEqual(5);
    for (const fill of fills) expect(fill).not.toMatch(/transparent/);
    expect(fills.filter((f) => f.includes("color-mix"))).toHaveLength(4);
    for (const fill of fills.filter((f) => f.includes("color-mix"))) {
      expect(fill).toMatch(/,\s*var\(--bg-secondary\)\)$/);
    }
  });
});

describe("in-dialog callouts draw the shared Callout (#9675)", () => {
  it.each(CALLOUT_HOST_CSS)("%s paints no status tint of its own", (file) => {
    expect(read(file)).not.toMatch(STATUS_TINT);
  });

  it.each(RETIRED_HOSTS)("%s uses no retired callout class", (file) => {
    const text = read(file);
    const found = RETIRED_CLASSES.filter((c) =>
      new RegExp(`${c.replace(/[-_]/g, "\\$&")}(?![a-zA-Z0-9_-])`).test(text)
    );
    expect(found).toEqual([]);
  });

  it.each(RETIRED_HOSTS.filter((f) => f.endsWith(".tsx")))("%s renders a Callout", (file) => {
    expect(read(file)).toMatch(/<Callout\b/);
  });
});
