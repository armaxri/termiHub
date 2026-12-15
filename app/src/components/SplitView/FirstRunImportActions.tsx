import { useState } from "react";
import { FileDown, FileInput } from "lucide-react";
import { ImportIcon } from "@/components/ui/transferIcons";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useDetectedImportSources } from "@/hooks/useDetectedImportSources";
import { BulkSshImportDialog } from "@/components/Sidebar/BulkSshImportDialog";
import { IMPORT_FROM_TOOL_ANCHOR } from "@/components/Settings/settingsAnchors";
import { IMPORT_FROM_TOOL_LABEL } from "@/components/Sidebar/ConnectionsEmptyState";

/** "Import 12 hosts from ~/.ssh/config…", with the right plural. */
export function sshImportLabel(count: number): string {
  return `Import ${count === 1 ? "1 host" : `${count} hosts`} from ~/.ssh/config…`;
}

/** "Import 3 PuTTY sessions…", with the right plural (#7198). */
export function puttyImportLabel(count: number): string {
  return `Import ${count === 1 ? "1 PuTTY session" : `${count} PuTTY sessions`}…`;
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
 * Every action is a secondary or ghost button: the start screen's one primary
 * is "New connection".
 */
export function FirstRunImportActions() {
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

  return (
    <div className="empty-window__row" data-testid="empty-window-import">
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
      <Button
        variant="ghost"
        size="sm"
        icon={<ImportIcon size={ICON_SIZE.sm} />}
        onClick={() => openSettingsTab({ category: "import", section: IMPORT_FROM_TOOL_ANCHOR })}
        data-testid="empty-window-import-other"
      >
        {IMPORT_FROM_TOOL_LABEL}
      </Button>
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
