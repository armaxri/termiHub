import { useCallback, useMemo, useState } from "react";
import { Network } from "lucide-react";
import { ImportIcon } from "@/components/ui/transferIcons";
import { BreakableToken, Button, toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { importInventoryHosts } from "@/services/api";
import { useDetectedImportSources } from "@/hooks/useDetectedImportSources";
import { open as openFileDialog } from "@/services/nativeDialog";
import type { InventoryHost } from "@/types/connection";
import { frontendError } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { useLockedStores } from "@/hooks/useLockedStores";
import { lockedCreateReason, type LockedStore } from "@/utils/lockedStores";
import { LockedStoreState } from "./LockedStoreState";
import { BulkSshImportDialog } from "@/components/Sidebar/BulkSshImportDialog";
import { FleetOnboardDialog } from "@/components/Sidebar/FleetOnboardDialog";
import { chooseConnectionsFile } from "@/components/ExportImport/chooseConnectionsFile";
import { isHostTemplate } from "@/services/fleetOnboard";
import { INVENTORY_FORMAT_HINT, noHostsText, readFailureTitle } from "./importFileMessages";
import "./ImportMigrationSettings.css";
import { AutomationFileSettings } from "./AutomationFileSettings";
import { WorkspaceFileSettings } from "./WorkspaceFileSettings";
import { PreferenceFileSettings } from "./PreferenceFileSettings";
import { FileTransferActions } from "./FileTransferActions";
import { SettingsField } from "./SettingsField";
import { SettingsPageLink } from "./SettingsPageLink";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import {
  IMPORT_BETWEEN_INSTALLS_ANCHOR,
  IMPORT_FROM_TOOL_ANCHOR,
  settingAnchor,
} from "./settingsAnchors";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { BACKUP_MOVE_HINT } from "./backupContents";

/**
 * Why "Onboard from a file…" is unavailable (#7198): onboarding copies the
 * settings of a host-based connection, so it needs one before a file is picked.
 */
export const FLEET_NEEDS_TEMPLATE_HINT =
  "Needs one SSH or Telnet connection to copy settings from. Create one first.";

/**
 * Settings → Import & migration (#4850, #5195): the single home for one-time
 * imports and exports. Imports are not daily actions (maintainer decision
 * 2026-10-16), so they live here rather than in the Connections sidebar or the
 * gear menu — each list's sidebar keeps only one "Import or export…" deep link
 * here, in its toolbar's "…" (#8178).
 *
 * Two groups (#6581), because bringing data in from another program and moving
 * termiHub data between installs are different jobs:
 * - **From another tool**: MobaXterm migration (the app-level
 *   `MobaxtermImportHost`, through the store), PuTTY migration (the app-level
 *   `PuttyImportHost`, #6583), `~/.ssh/config` bulk import
 *   (`BulkSshImportDialog`, #1731) and CSV / inventory fleet onboarding
 *   (`FleetOnboardDialog`, #1961; unavailable, with a "New connection"
 *   button, until a host-based connection exists to copy, #7198). A source
 *   found on this computer (saved PuTTY sessions, a MobaXterm configuration,
 *   hosts in `~/.ssh/config`) moves to the top with what was found, PuTTY first.
 * - **Between termiHub installs**: JSON connection import / export (the
 *   app-level `ImportDialog` / `ExportDialog`), JSON automation import / export
 *   (`AutomationFileSettings`, #5818), JSON workspace import / export
 *   (`WorkspaceFileSettings`, #8178), settings only, keyboard shortcuts and
 *   themes (`PreferenceFileSettings`, #8914) and a link to Backup & restore.
 *
 * While a newer termiHub saved the connections or workspaces (#9383), the page
 * opens with the shared locked state (its "What happened?" reopens the
 * recovery dialog), and every importer that writes them is off with that
 * reason up front, rather than failing when it saves.
 *
 * Each group carries a `data-settings-anchor`, so sidebar links land on it with
 * `openSettingsTab({ category: "import", section })`.
 */
export function ImportMigrationSettings() {
  // RDP/VNC are named only while those types are ungated (#5365).
  const experimental = useExperimentalFeatures();
  const setMobaxtermImportOpen = useAppStore((s) => s.setMobaxtermImportOpen);
  const setPuttyImportOpen = useAppStore((s) => s.setPuttyImportOpen);
  const setImportDialog = useAppStore((s) => s.setImportDialog);
  const setExportDialogOpen = useAppStore((s) => s.setExportDialogOpen);
  const bulkAddConnections = useAppStore((s) => s.bulkAddConnections);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const { folders, connections } = useProjectedConnections();
  // Onboarding copies a host-based connection (#7198): without one, say so before
  // a file is picked rather than after.
  const hasFleetTemplate = connections.some((c) => isHostTemplate(c, connectionTypes));
  // Stores a newer termiHub saved (#9383): what imports into them cannot be saved.
  const allLocked = useLockedStores();
  const locked = useMemo<LockedStore[]>(
    () => allLocked.filter((store) => store === "connections" || store === "workspaces"),
    [allLocked]
  );
  const connectionsLockedReason = locked.includes("connections")
    ? lockedCreateReason(["connections"])
    : undefined;

  // Sources found on this computer go first (#6581); the hook is shared with
  // the empty start screen (#6578).
  const { mobaxterm: discovery, sshHostCount, puttySessionCount } = useDetectedImportSources();
  const [sshImportOpen, setSshImportOpen] = useState(false);
  const [fleetRows, setFleetRows] = useState<InventoryHost[] | null>(null);
  const [fleetPath, setFleetPath] = useState<string | undefined>(undefined);

  /**
   * Pick a CSV / inventory file and open the fleet-onboard dialog with its
   * hosts (#1961). A cancelled picker is a no-op; a read/parse failure or an
   * empty/host-less file surfaces a toast rather than an empty dialog.
   */
  const handleImportCsv = useCallback(async () => {
    const selected = await openFileDialog({
      multiple: false,
      filters: [{ name: "Inventory", extensions: ["csv", "txt", "tsv"] }],
    });
    if (typeof selected !== "string") return;
    try {
      const hosts = await importInventoryHosts(selected);
      if (hosts.length === 0) {
        // toast-policy: explains-outcome — nothing is imported, and this says why
        toast.info(noHostsText(selected));
        return;
      }
      setFleetPath(selected);
      setFleetRows(hosts);
    } catch (err) {
      // The backend's reason, in the toast and the LogViewer (#6813).
      frontendError("import_migration", `failed to read inventory file: ${errorMessage(err)}`);
      toast.failure({ title: readFailureTitle(selected), reason: err });
    }
  }, []);

  /** Pick a termiHub connections JSON file and open the import preview. */
  const handleImportJson = useCallback(
    () => chooseConnectionsFile((json, name) => setImportDialog(true, json, name)),
    [setImportDialog]
  );

  const mobaxtermFound = discovery.status === "found";
  const sshHostsFound = sshHostCount !== null && sshHostCount > 0;
  const puttyFound = puttySessionCount !== null && puttySessionCount > 0;

  const mobaxtermSection = (
    <section
      key="mobaxterm"
      className="import-migration__group"
      data-testid="import-migration-mobaxterm"
      data-detected={mobaxtermFound || undefined}
    >
      <SettingsField
        anchor={settingAnchor("importMobaxterm")}
        label="Import from MobaXterm"
        hint={
          <>
            {/* What was found leads the row, above the explanation (#6581). */}
            <span className="import-migration__hint" data-testid="import-migration-mobaxterm-hint">
              {discovery.status === "checking" && "Looking for MobaXterm on this computer…"}
              {discovery.status === "found" && (
                <>
                  Found MobaXterm configuration at{" "}
                  <BreakableToken className="import-migration__path" text={discovery.path} />
                </>
              )}
              {discovery.status === "none" &&
                "No MobaXterm configuration was found on this computer. You can pick a MobaXterm.ini or an exported .mxtsessions file."}
            </span>
            <span className="import-migration__line">
              Brings sessions and folders over. You pick what to import.
            </span>
          </>
        }
        help={
          <>
            Imports SSH (with keys and jump hosts), Telnet, Serial, {experimental && "RDP, VNC, "}
            FTP, local shell and WSL sessions, folders included. You see a preview first. Passwords
            are never imported.
          </>
        }
        helpTestId="import-migration-mobaxterm-help"
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<ImportIcon size={ICON_SIZE.sm} />}
            onClick={() => setMobaxtermImportOpen(true)}
            disabledReason={connectionsLockedReason}
            data-testid="import-migration-mobaxterm-btn"
          >
            Import from MobaXterm…
          </Button>
        }
      />
    </section>
  );

  const puttySection = (
    <section
      key="putty"
      className="import-migration__group"
      data-testid="import-migration-putty"
      data-detected={puttyFound || undefined}
    >
      <SettingsField
        anchor={settingAnchor("importPutty")}
        label="Import from PuTTY"
        hint={
          <>
            {/* What was found leads the row, as for MobaXterm (#6581). */}
            <span className="import-migration__hint" data-testid="import-migration-putty-hint">
              {puttySessionCount === null && "Looking for PuTTY on this computer…"}
              {puttyFound &&
                `Found ${puttySessionCount === 1 ? "1 PuTTY session" : `${puttySessionCount} PuTTY sessions`} on this computer.`}
              {puttySessionCount === 0 &&
                "No saved PuTTY sessions were found on this computer. You can pick a .reg export of PuTTY's settings."}
            </span>
            <span className="import-migration__line">
              Brings sessions and accepted host keys over. You pick what to import.
            </span>
          </>
        }
        help={
          <>
            Imports SSH (with key files, proxies and jump hosts), Telnet and Serial sessions, plus
            the SSH host keys PuTTY accepted. On Windows they are read from this computer. Anywhere
            else, export PuTTY&apos;s registry key to a .reg file on the old computer and pick it
            here. You see a preview first. Passwords are never imported.
          </>
        }
        helpTestId="import-migration-putty-help"
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<ImportIcon size={ICON_SIZE.sm} />}
            onClick={() => setPuttyImportOpen(true)}
            disabledReason={connectionsLockedReason}
            data-testid="import-migration-putty-btn"
          >
            Import from PuTTY…
          </Button>
        }
      />
    </section>
  );

  const sshConfigSection = (
    <section
      key="ssh-config"
      className="import-migration__group"
      data-testid="import-migration-ssh-config"
      data-detected={sshHostsFound || undefined}
    >
      <SettingsField
        anchor={settingAnchor("importSshConfig")}
        label="Import from ~/.ssh/config"
        hint={
          <>
            {sshHostsFound && (
              <span
                className="import-migration__hint"
                data-testid="import-migration-ssh-config-hint"
              >
                Found {sshHostCount === 1 ? "1 host" : `${sshHostCount} hosts`} in ~/.ssh/config on
                this computer.
              </span>
            )}
            <span className="import-migration__line">
              Creates SSH connections from its hosts. You pick the hosts and the folder.
            </span>
          </>
        }
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<ImportIcon size={ICON_SIZE.sm} />}
            onClick={() => setSshImportOpen(true)}
            disabledReason={connectionsLockedReason}
            data-testid="import-migration-ssh-config-btn"
          >
            Import from ~/.ssh/config…
          </Button>
        }
      />
    </section>
  );

  const inventorySection = (
    <section
      key="inventory"
      className="import-migration__group"
      data-testid="import-migration-inventory"
    >
      <SettingsField
        anchor={settingAnchor("importInventory")}
        label="Onboard hosts from a CSV / inventory"
        hint={
          <>
            <span className="import-migration__line">
              Creates many connections at once from a CSV, TSV or text file.
            </span>
            {!hasFleetTemplate && (
              <span
                id="import-migration-csv-needs-template"
                className="import-migration__line import-migration__hint"
                data-testid="import-migration-csv-needs-template"
              >
                {FLEET_NEEDS_TEMPLATE_HINT}
              </span>
            )}
          </>
        }
        help={
          <>
            Each host copies the settings of an existing SSH or Telnet connection.{" "}
            <span data-testid="import-migration-csv-format">{INVENTORY_FORMAT_HINT}</span>
          </>
        }
        helpTestId="import-migration-csv-help"
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={<ImportIcon size={ICON_SIZE.sm} />}
              onClick={() => void handleImportCsv()}
              disabled={!hasFleetTemplate}
              disabledReason={connectionsLockedReason}
              aria-describedby={
                hasFleetTemplate || connectionsLockedReason
                  ? undefined
                  : "import-migration-csv-needs-template"
              }
              data-testid="import-migration-csv-btn"
            >
              Onboard from a file…
            </Button>
            {!hasFleetTemplate && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Network size={ICON_SIZE.sm} />}
                onClick={() => openConnectionEditorTab("new")}
                disabledReason={connectionsLockedReason}
                data-testid="import-migration-csv-new-connection"
              >
                New connection
              </Button>
            )}
          </>
        }
      />
    </section>
  );

  // Sources found on this computer come first (#6581), PuTTY ahead of the others
  // (#6583); the rest keep their order.
  const fromToolSections = [
    { node: mobaxtermSection, detected: mobaxtermFound, detectedRank: 1 },
    { node: puttySection, detected: puttyFound, detectedRank: 0 },
    { node: sshConfigSection, detected: sshHostsFound, detectedRank: 2 },
    { node: inventorySection, detected: false, detectedRank: 3 },
  ]
    .map((s, i) => ({ ...s, rank: s.detected ? s.detectedRank : 10 + i }))
    .sort((a, b) => a.rank - b.rank)
    .map((s) => s.node);

  return (
    <div className="settings-panel__section" data-testid="import-migration-settings">
      {locked.length > 0 && (
        <LockedStoreState stores={locked} data-testid="import-migration-locked" />
      )}
      <section
        className="import-migration__category"
        data-testid="import-migration-from-tool"
        data-settings-anchor={IMPORT_FROM_TOOL_ANCHOR}
        aria-labelledby="import-migration-from-tool-heading"
        tabIndex={-1}
      >
        <SettingsSectionHeading
          id="import-migration-from-tool-heading"
          data-testid="import-migration-from-tool-heading"
        >
          From another tool
        </SettingsSectionHeading>
        <p className="settings-panel__description">
          Bring connections into termiHub from another program or from files on this computer.
        </p>
        {fromToolSections}
      </section>

      <section
        className="import-migration__category"
        data-testid="import-migration-between-installs"
        data-settings-anchor={IMPORT_BETWEEN_INSTALLS_ANCHOR}
        aria-labelledby="import-migration-between-installs-heading"
        tabIndex={-1}
      >
        <SettingsSectionHeading
          id="import-migration-between-installs-heading"
          data-testid="import-migration-between-installs-heading"
        >
          Between termiHub installs
        </SettingsSectionHeading>
        <p className="settings-panel__description">
          Move what you set up in termiHub to another computer or another termiHub install.
        </p>

        <section className="import-migration__group" data-testid="import-migration-json">
          <SettingsField
            anchor={settingAnchor("importExportConnections")}
            label="Import / export connections"
            hint={
              <>
                <span className="import-migration__line">
                  Move saved connections and folders between termiHub installs as a JSON file,
                  optionally with encrypted credentials.
                </span>
                {/* Everything else moves with a backup; say so (#6480). The one way there is
                    under Back up or move everything below (#6733). */}
                <span
                  className="import-migration__line"
                  data-testid="import-migration-json-backup-line"
                >
                  To move everything, including settings, use Back up or move everything below.
                </span>
              </>
            }
            actions={
              <FileTransferActions
                noun="connections"
                onImport={() => void handleImportJson()}
                onExport={() => setExportDialogOpen(true)}
                importBlockedReason={connectionsLockedReason}
                importTestId="import-migration-json-import-btn"
                exportTestId="import-migration-json-export-btn"
              />
            }
          />
        </section>

        <AutomationFileSettings />

        <WorkspaceFileSettings />

        <PreferenceFileSettings />

        <section className="import-migration__group" data-testid="import-migration-backup">
          <SettingsField
            label="Back up or move everything"
            hint={BACKUP_MOVE_HINT}
            hintTestId="import-migration-backup-hint"
            actions={
              <SettingsPageLink
                to={{ category: "backup" }}
                data-testid="import-migration-backup-link"
              >
                Open backup &amp; restore
              </SettingsPageLink>
            }
          />
        </section>
      </section>

      <BulkSshImportDialog
        open={sshImportOpen}
        onOpenChange={setSshImportOpen}
        folders={folders}
        existingConnections={connections}
        onImport={bulkAddConnections}
      />
      <FleetOnboardDialog
        open={fleetRows !== null}
        onOpenChange={(open) => {
          if (!open) setFleetRows(null);
        }}
        rows={fleetRows ?? []}
        sourceLabel="a CSV inventory"
        sourcePath={fleetPath}
      />
    </div>
  );
}
