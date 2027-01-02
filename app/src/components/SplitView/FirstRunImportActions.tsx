import { useState } from "react";
import { FileDown, FileInput } from "lucide-react";
import { ActionKeyTooltip, Button } from "@/components/ui";
import { useOneRowOrStack } from "@/components/ui/useOneRowOrStack";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useDetectedImportSources } from "@/hooks/useDetectedImportSources";
import { BulkSshImportDialog } from "@/components/Sidebar/BulkSshImportDialog";
import { IMPORT_FROM_TOOL_ANCHOR } from "@/components/Settings/settingsAnchors";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";

/** "Import 12 hosts from ~/.ssh/config…", with the right plural. */
export function sshImportLabel(count: number): string {
  return `Import ${count === 1 ? "1 host" : `${count} hosts`} from ~/.ssh/config…`;
}

/** "Import 3 PuTTY sessions…", with the right plural (#7198). */
export function puttyImportLabel(count: number): string {
  return `Import ${count === 1 ? "1 PuTTY session" : `${count} PuTTY sessions`}…`;
}

/** Props of {@link FirstRunImportActions}. */
export interface FirstRunImportActionsProps {
  /** Opens the backup restore; omitted, the row has no restore link (#9106). */
  onRestore?: () => void;
}

/**
 * The import route on the empty start screen (#6578): most new users come from
 * another tool, so what that tool left on this computer is offered right here.
 *
 * - Saved PuTTY sessions found (#7198): "Import N PuTTY sessions…" opens the
 *   PuTTY importer. It comes first, as in Settings ▸ Import & migration (#6583):
 *   PuTTY is the tool a Windows newcomer most likely comes from.
 * - A MobaXterm configuration found: "Import from MobaXterm…" opens the
 *   MobaXterm importer.
 * - Hosts in `~/.ssh/config`: "Import N hosts from ~/.ssh/config…" opens the
 *   bulk SSH import.
 * - Always (#7198): a quiet "Import from another tool…" link to Settings ▸
 *   Import & migration ▸ From another tool, after any found source. A user
 *   whose tool was not found (or who brings a CSV inventory) still has a route.
 *
 * - With `onRestore` (#9106): a quiet "Restore from backup…" link right after
 *   it, the same ghost button, since few first-run users have a backup. The
 *   found sources take one row and the two quiet links the next, so the links
 *   never wrap apart.
 * - The found sources are one group (#10104), as a ConfirmDialog's buttons
 *   (#9863): one row while they fit, else one column of equal-width buttons,
 *   never a wrap that leaves one button alone on a second line.
 *
 * Every action is a secondary or ghost button: the start screen's one primary
 * is "New connection".
 */
export function FirstRunImportActions({ onRestore }: FirstRunImportActionsProps = {}) {
  const setMobaxtermImportOpen = useAppStore((s) => s.setMobaxtermImportOpen);
  const setPuttyImportOpen = useAppStore((s) => s.setPuttyImportOpen);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const bulkAddConnections = useAppStore((s) => s.bulkAddConnections);
  const { folders, connections } = useProjectedConnections();
  const { mobaxterm, sshHostCount, puttySessionCount } = useDetectedImportSources();
  const [sshImportOpen, setSshImportOpen] = useState(false);

  const mobaxtermFound = mobaxterm.status === "found";
  const sshHosts = sshHostCount ?? 0;
  const puttySessions = puttySessionCount ?? 0;
  const anyFound = puttySessions > 0 || mobaxtermFound || sshHosts > 0;
  // Measured again when a found source (and so a button label) changes.
  const [setFoundEl, foundStacked] = useOneRowOrStack(
    [puttySessions, mobaxtermFound, sshHosts].join("\u0000")
  );

  return (
    <div className="empty-window__import" data-testid="empty-window-import">
      {anyFound && (
        <div
          ref={setFoundEl}
          className="empty-window__row empty-window__found"
          data-stacked={foundStacked ? "" : undefined}
          data-testid="empty-window-import-found"
        >
          {puttySessions > 0 && (
            <Button
              variant="secondary"
              size="sm"
              icon={<FileInput size={ICON_SIZE.sm} />}
              onClick={() => setPuttyImportOpen(true)}
              data-testid="empty-window-import-putty"
            >
              {puttyImportLabel(puttySessions)}
            </Button>
          )}
          {mobaxtermFound && (
            <Button
              variant="secondary"
              size="sm"
              icon={<FileInput size={ICON_SIZE.sm} />}
              onClick={() => setMobaxtermImportOpen(true)}
              data-testid="empty-window-import-mobaxterm"
            >
              Import from MobaXterm…
            </Button>
          )}
          {sshHosts > 0 && (
            <Button
              variant="secondary"
              size="sm"
              icon={<FileDown size={ICON_SIZE.sm} />}
              onClick={() => setSshImportOpen(true)}
              data-testid="empty-window-import-ssh-config"
            >
              {sshImportLabel(sshHosts)}
            </Button>
          )}
        </div>
      )}
      {/* The quiet links stay together on one line (#9106). */}
      <div className="empty-window__row" data-testid="empty-window-import-links">
        <ActionKeyTooltip action="import-from-tool">
          <Button
            variant="ghost"
            size="sm"
            icon={<FIRST_STEP_ACTIONS.importFromTool.icon size={ICON_SIZE.sm} />}
            onClick={() =>
              openSettingsTab({ category: "import", section: IMPORT_FROM_TOOL_ANCHOR })
            }
            data-testid="empty-window-import-other"
          >
            {FIRST_STEP_ACTIONS.importFromTool.label}
          </Button>
        </ActionKeyTooltip>
        {onRestore && (
          <ActionKeyTooltip action="restore-backup">
            <Button
              variant="ghost"
              size="sm"
              icon={<FIRST_STEP_ACTIONS.restoreFromBackup.icon size={ICON_SIZE.sm} />}
              onClick={onRestore}
              data-testid="empty-window-restore"
            >
              {FIRST_STEP_ACTIONS.restoreFromBackup.label}
            </Button>
          </ActionKeyTooltip>
        )}
      </div>
      {sshHosts > 0 && (
        <BulkSshImportDialog
          open={sshImportOpen}
          onOpenChange={setSshImportOpen}
          folders={folders}
          existingConnections={connections}
          onImport={bulkAddConnections}
        />
      )}
    </div>
  );
}
