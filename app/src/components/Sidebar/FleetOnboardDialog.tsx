import { useEffect, useMemo, useRef, useState } from "react";
import {} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  Button,
  Checkbox,
  Modal,
  Select,
  EmptyState,
  PickAllHeader,
  pickCountLabel,
  type PickNoun,
} from "@/components/ui";
import { toast, Tooltip } from "@/components/ui";
import type { InventoryHost, SavedConnection } from "@/types/connection";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import {
  importFolderOptions,
  resolveImportFolderId,
  ROOT_FOLDER_VALUE,
} from "@/services/sshConfigImport";
import { buildTemplatedConnections, isHostTemplate } from "@/services/fleetOnboard";
import { compareNames } from "@/utils/locale";
import { connectionTypeName } from "@/utils/connectionTypeDisplayName";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import { pathBaseName } from "@/services/importLocalPaths";
import "./BulkSshImportDialog.css";
import "./FleetOnboardDialog.css";

interface FleetOnboardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The hosts to onboard, from a CSV inventory or a network-scan result. */
  rows: InventoryHost[];
  /** Where the rows came from, shown in the dialog copy (e.g. "CSV inventory"). */
  sourceLabel: string;
  /** The file the rows were read from, named above the list (import-1, #7524). */
  sourcePath?: string;
}

/** A template option: its name, then its type's display name when it has one (#9945). */
function templateLabel(name: string, typeName: string): string {
  return typeName ? `${name} (${typeName})` : name;
}

/** One-line summary of a row's per-host overrides, or "" when it inherits all. */
function overrideSummary(row: InventoryHost): string {
  const parts: string[] = [];
  if (row.username) parts.push(`user ${row.username}`);
  if (row.port !== undefined) parts.push(`port ${row.port}`);
  return parts.join(" · ");
}

/** The noun of the host pick list. */
const HOSTS: PickNoun = { one: "host", many: "hosts" };

/**
 * The count line above the host list (#8564): the shared "N of M hosts
 * selected" over the hosts that can be ticked. Hosts the skip filter drops
 * are named as skipped, not counted (#6698).
 */
function onboardSummary(ticked: number, tickable: number, skipped: number): string {
  const count = pickCountLabel(ticked, tickable, HOSTS);
  return skipped === 0 ? count : `${count} · ${skipped} already in this folder, skipped`;
}

/**
 * Fleet-onboard dialog (#1961): create many saved connections from one existing
 * connection used as a **template**, sourcing the hosts from a CSV inventory.
 * The user picks the template connection (only host-based types are offered, and
 * nothing is pre-selected), a target
 * folder, and whether to skip hosts that already exist; each row becomes a saved
 * connection reusing the template's type and settings with its host (and any
 * per-row port/username) stamped in.
 *
 * Self-contained on the store (templates, folders, bulk-add) so the connection
 * list can open it with just a `rows` array.
 */
export function FleetOnboardDialog({
  open,
  onOpenChange,
  rows,
  sourceLabel,
  sourcePath,
}: FleetOnboardDialogProps) {
  const { connections, folders } = useProjectedConnections();
  const bulkAddConnections = useAppStore((s) => s.bulkAddConnections);
  const connectionTypes = useAppStore((s) => s.connectionTypes);

  const [templateId, setTemplateId] = useState<string>("");
  const [folderId, setFolderId] = useState<string>(ROOT_FOLDER_VALUE);
  const [dedupe, setDedupe] = useState(true);
  // Rows the user unticked, by index (import-1, #7524): every row starts
  // ticked, like the other importers' preview lists.
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());

  const templateCandidates = useMemo(
    () => connections.filter((c) => isHostTemplate(c, connectionTypes)),
    [connections, connectionTypes]
  );
  const templateOptions = useMemo(
    () =>
      templateCandidates
        .map((c) => ({
          value: c.id,
          label: templateLabel(c.name, connectionTypeName(connectionTypes, c.config?.type)),
        }))
        .sort((a, b) => compareNames(a.label, b.label)),
    [templateCandidates, connectionTypes]
  );
  const folderOptions = useMemo(() => importFolderOptions(folders), [folders]);

  // Reset the form only on the closed -> open transition. Depending on the
  // connections projection here would wipe the user's picked template whenever
  // the projection re-emits while the dialog is open (#3813).
  const wasOpen = useRef(false);
  // The outcome message of an import is raised once the dialog has closed
  // (#6708). Raised while the dialog is still open it would land in the
  // dialog's inline status line (#5830) and vanish with the dialog.
  const afterClose = useToastAfterClose(open);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setFolderId(ROOT_FOLDER_VALUE);
      setDedupe(true);
      setUnticked(new Set());
      // No default: the user must pick the template explicitly, so hosts are
      // never silently stamped from whichever connection happens to be first.
      setTemplateId("");
    }
    wasOpen.current = open;
  }, [open]);

  const template: SavedConnection | undefined = templateCandidates.find((c) => c.id === templateId);
  const noTemplates = templateCandidates.length === 0;
  // The import as it would run now (#6698): the count, the Add label and the
  // row marks follow the skip filter, so a host already in the folder is
  // named before the user commits, not counted as one to add.
  // The skip marks cover every row, ticked or not; Add counts the ticked ones.
  const marks = useMemo(
    () =>
      template
        ? buildTemplatedConnections(rows, template, resolveImportFolderId(folderId), connections, {
            dedupe,
          })
        : null,
    [rows, template, folderId, connections, dedupe]
  );
  const skippedHosts = useMemo(() => new Set(marks?.skipped.map((row) => row.host) ?? []), [marks]);
  const chosenRows = useMemo(() => rows.filter((_, i) => !unticked.has(i)), [rows, unticked]);
  const preview = useMemo(
    () =>
      template
        ? buildTemplatedConnections(
            chosenRows,
            template,
            resolveImportFolderId(folderId),
            connections,
            { dedupe }
          )
        : null,
    [chosenRows, template, folderId, connections, dedupe]
  );
  const addCount = preview ? preview.connections.length : chosenRows.length;
  // Skipped rows cannot be ticked into the import; the box ticks the rest.
  const tickable = rows.flatMap((row, i) => (skippedHosts.has(row.host) ? [] : [i]));
  const tickedCount = tickable.filter((i) => !unticked.has(i)).length;
  // Nothing ticked adds nothing. When every host is skipped, Add still says
  // why, as before.
  const canImport =
    !!template && chosenRows.length > 0 && (tickedCount > 0 || tickable.length === 0);

  const toggleRow = (index: number) =>
    setUnticked((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  const tickAll = (checked: boolean) => setUnticked(checked ? new Set() : new Set(tickable));

  const handleImport = () => {
    if (!template) return;
    const { connections: built, skipped } = buildTemplatedConnections(
      chosenRows,
      template,
      resolveImportFolderId(folderId),
      connections,
      { dedupe }
    );
    if (built.length === 0) {
      const message =
        skipped.length > 0
          ? `All ${skipped.length} host${skipped.length === 1 ? "" : "s"} already exist here — nothing to add.`
          : "No hosts to add.";
      // toast-policy: explains-outcome — nothing is added, and this says why
      afterClose(() => toast.info(message));
      onOpenChange(false);
      return;
    }
    bulkAddConnections(built);
    if (skipped.length > 0) {
      const message = `Skipped ${skipped.length} host${skipped.length === 1 ? "" : "s"} already present in this folder.`;
      // toast-policy: explains-outcome — says which hosts were left out
      afterClose(() => toast.info(message));
    }
    onOpenChange(false);
  };

  const addLabel = canImport && template ? `Add ${addCount}` : "Add";

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Onboard hosts from a template"
      description={`Create a saved connection per host from ${sourceLabel}, reusing an existing connection as the template.`}
      size="lg"
      data-testid="fleet-onboard-dialog"
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            data-testid="fleet-onboard-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleImport}
            disabled={!canImport}
            data-testid="fleet-onboard-import"
          >
            {addLabel}
          </Button>
        </>
      }
    >
      {noTemplates ? (
        <EmptyState
          variant="panel"
          icon={<MEANING_ICONS.host size={ICON_SIZE.lg} aria-hidden />}
          title="Create a host-based connection (e.g. SSH or Telnet) first, then use it as a template to onboard hosts in bulk."
          data-testid="fleet-onboard-no-templates"
        />
      ) : rows.length === 0 ? (
        <EmptyState
          variant="panel"
          icon={<MEANING_ICONS.host size={ICON_SIZE.lg} aria-hidden />}
          title={<>No hosts to onboard from {sourceLabel}.</>}
          data-testid="fleet-onboard-empty"
        />
      ) : (
        <div className="bulk-ssh-import">
          {sourcePath && (
            <p className="fleet-onboard__source" data-testid="fleet-onboard-source">
              {/* The file's full path in the shared tooltip, never a native
                  title (#9896). */}
              Reading hosts from{" "}
              <Tooltip content={sourcePath}>
                <span data-path={sourcePath} data-testid="fleet-onboard-source-file">
                  {pathBaseName(sourcePath)}
                </span>
              </Tooltip>
            </p>
          )}
          <div className="bulk-ssh-import__folder">
            <label className="bulk-ssh-import__folder-label" htmlFor="fleet-onboard-template">
              Template connection
            </label>
            <Select
              value={templateId}
              onChange={setTemplateId}
              options={templateOptions}
              placeholder="Pick a connection to copy"
              aria-label="Template connection"
              data-testid="fleet-onboard-template"
            />
          </div>

          <div className="bulk-ssh-import__folder">
            <label className="bulk-ssh-import__folder-label" htmlFor="fleet-onboard-folder">
              Import into
            </label>
            <Select
              value={folderId}
              onChange={setFolderId}
              options={folderOptions}
              aria-label="Target folder"
              data-testid="fleet-onboard-folder"
            />
          </div>

          <label className="bulk-ssh-import__option">
            <Checkbox
              checked={dedupe}
              onCheckedChange={(checked) => setDedupe(checked === true)}
              aria-label="Skip hosts that already exist"
              data-testid="fleet-onboard-dedupe"
            />
            <span className="bulk-ssh-import__option-label">
              Skip hosts already present in the target folder
            </span>
          </label>

          <PickAllHeader
            total={tickable.length}
            ticked={tickedCount}
            onCheckedChange={tickAll}
            noun={HOSTS}
            label={onboardSummary(tickedCount, tickable.length, skippedHosts.size)}
            testIdPrefix="fleet-onboard"
          />

          <ul className="ssh-config-import__list" data-testid="fleet-onboard-list">
            {rows.map((row, i) => {
              const overrides = overrideSummary(row);
              const skipped = skippedHosts.has(row.host);
              return (
                <li key={`${row.host}-${i}`}>
                  {/* A skipped row is muted, so it never reads as one to add. */}
                  <label
                    className={`bulk-ssh-import__row${skipped ? " bulk-ssh-import__row--skipped" : ""}`}
                    data-testid={`fleet-onboard-host-${row.host}`}
                    data-skipped={skipped || undefined}
                  >
                    <Checkbox
                      checked={!skipped && !unticked.has(i)}
                      onCheckedChange={() => toggleRow(i)}
                      disabled={skipped}
                      aria-label={`Onboard ${row.label}`}
                      data-testid={`fleet-onboard-check-${row.host}`}
                    />
                    <span className="ssh-config-import__row-text">
                      <span className="ssh-config-import__row-name">{row.label}</span>
                      <span className="ssh-config-import__row-chain">
                        {row.host}
                        {overrides ? ` · ${overrides}` : ""}
                      </span>
                      {skipped && (
                        <span
                          className="bulk-ssh-import__present"
                          data-testid={`fleet-onboard-skipped-${row.host}`}
                        >
                          Already in this folder, skipped
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Modal>
  );
}
