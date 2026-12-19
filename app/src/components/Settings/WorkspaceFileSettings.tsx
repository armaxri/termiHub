import { ExportIcon, ImportIcon } from "@/components/ui/transferIcons";
import { Button } from "@/components/ui";
import { useWorkspaceFiles } from "@/components/WorkspaceSidebar/useWorkspaceFiles";
import { SettingsField } from "./SettingsField";
import { IMPORT_WORKSPACES_ANCHOR } from "./settingsAnchors";

import { ICON_SIZE } from "@/components/ui/iconSize";

/**
 * Settings → Import & migration → workspaces (#8178): moving workspaces between
 * termiHub installs as a JSON file, beside the automations. The Workspaces
 * sidebar's "Import or export…" lands here. Tabs of an imported workspace that
 * would run a command wait for confirmation (#4434).
 */
export function WorkspaceFileSettings() {
  const files = useWorkspaceFiles();
  return (
    <section
      className="import-migration__group"
      data-testid="import-migration-workspaces"
      data-settings-anchor={IMPORT_WORKSPACES_ANCHOR}
    >
      <SettingsField
        label="Import / export workspaces"
        hint="Move saved workspaces between termiHub installs as a JSON file. Tabs of an imported workspace that would run a command wait until you confirm them."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={<ImportIcon size={ICON_SIZE.sm} />}
              onClick={files.importFile}
              data-testid="import-migration-workspaces-import-btn"
            >
              Import workspaces…
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<ExportIcon size={ICON_SIZE.sm} />}
              onClick={files.exportAll}
              data-testid="import-migration-workspaces-export-btn"
            >
              Export all workspaces…
            </Button>
          </>
        }
      />
    </section>
  );
}
