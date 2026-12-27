import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

/**
 * Guard (#9675): every in-dialog warning, info or refusal box draws the shared
 * `ui/Callout`. These dialogs each used to hand-build their own tinted box,
 * with its own tint, padding, title weight and icon size. A stylesheet below
 * must not paint a status tint again, and the old per-component callout
 * classes must not come back.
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
];

/** A status tint: a status colour mixed into a fill, or a tint token. */
const STATUS_TINT =
  /background(?:-color)?:[^;]*(?:color-mix\(in srgb,\s*var\(--(?:color-(?:success|warning|error|info))\)|var\(--(?:bg-warning|color-error-bg)\))/;

function read(rel: string): string {
  return readFileSync(join(SRC_DIR, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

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
