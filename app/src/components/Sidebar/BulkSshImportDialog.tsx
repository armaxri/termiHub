import { useEffect, useId, useMemo, useState } from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  Button,
  Checkbox,
  Modal,
  Select,
  PickAllHeader,
  pickCountLabel,
  type PickNoun,
} from "@/components/ui";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import type { SshConfigImportConnection } from "@/types/connection";
import { importSshConfigConnections } from "@/services/api";
import {
  buildBulkSshConnections,
  importRouteSuffix,
  importFolderOptions,
  presentSshConfigHosts,
  resolveImportFolderId,
  ROOT_FOLDER_VALUE,
} from "@/services/sshConfigImport";
import { PRESENT_SKIPPED_LABEL } from "@/services/importPresence";
import {
  SSH_CONFIG_FILE,
  SshConfigEmpty,
  SshConfigReadFailure,
} from "@/components/ConnectionEditor/SshConfigHostPicker";
import { errorMessage } from "@/utils/errorMessage";
import {
  hasSshConfigImportWarnings,
  SshConfigImportWarnings,
} from "@/components/ConnectionEditor/SshConfigImportWarnings";
import "./BulkSshImportDialog.css";

/** The noun of the host pick list. */
const HOSTS: PickNoun = { one: "host", many: "hosts" };

interface BulkSshImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Folders offered as import targets (root is always added first). */
  folders: ConnectionFolder[];
  /** Existing connections, used for per-folder name-collision handling. */
  existingConnections: SavedConnection[];
  /** Called with the freshly built saved connections to persist in bulk. */
  onImport: (connections: SavedConnection[]) => void;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; connections: SshConfigImportConnection[] }
  | { status: "error"; reason: string };

/** `user@host:port`, omitting an empty user and a default (22) port. */
function targetSummary(conn: SshConfigImportConnection): string {
  const port = conn.port && conn.port !== 22 ? `:${conn.port}` : "";
  return conn.username ? `${conn.username}@${conn.host}${port}` : `${conn.host}${port}`;
}

/**
 * The line under the selection that says what Import does (#6698): why it is
 * disabled when every host is already there or nothing new is selected, and
 * how many hosts are skipped because they are already there (#8111).
 */
function importSummary(
  adding: number,
  skipped: number,
  importable: number,
  direct: number
): string {
  if (importable === 0)
    return `All ${plural(skipped)} are already in this folder. Nothing new to import.`;
  if (adding === 0) return "Select the hosts to import.";
  // A ticked ProxyCommand host connects directly once imported (#7820): say so
  // where the user confirms the import, not only on its row.
  const directNote =
    direct === 0
      ? ""
      : ` (${direct} will connect directly, without ${direct === 1 ? "its" : "their"} ProxyCommand)`;
  if (skipped === 0) return `Adds ${plural(adding)}${directNote}.`;
  return `Adds ${plural(adding)}${directNote}; skips ${plural(skipped)} already in this folder.`;
}

/** `1 host`, `3 hosts`. */
function plural(n: number): string {
  return `${n} host${n === 1 ? "" : "s"}`;
}

/**
 * Why ProxyCommand hosts are not selected (#7820), or "" when none are held
 * back. Shown under the summary, so the reason is at the level where the user
 * decides, not only in each row's warning.
 */
function heldBackSummary(heldBack: number): string {
  if (heldBack === 0) return "";
  const subject = heldBack === 1 ? "1 host uses a" : `${heldBack} hosts use a`;
  const object = heldBack === 1 ? "it" : "them";
  return `${subject} ProxyCommand termiHub can't run and ${heldBack === 1 ? "is" : "are"} not selected: termiHub would connect to ${object} directly, not through the proxy. Tick ${object} one at a time to import anyway.`;
}

/**
 * Bulk importer for whole SSH connections from the user's `~/.ssh/config`
 * (#1731). Reuses the #1722 backend command `import_ssh_config_connections`,
 * which returns every concrete `Host` alias as a resolved connection, and lets
 * the user multi-select several of them, pick a target folder, and create a
 * saved SSH connection per selection in one action (via the store's bulk-add).
 *
 * Every host starts selected (#6698), like the other importers, except hosts
 * with a `ProxyCommand` termiHub can't run (#7756; `ssh -W` and `nc -X` are
 * translated, #7857): a line under the summary says why, and
 * "Select all" leaves them out too, so each is ticked on purpose (#7820). Each host lists the directives the import
 * cannot carry ({@link SshConfigImportWarnings}). Hosts already
 * in the chosen folder (same `Host` alias, or the same user, host, port and
 * jump chain — {@link presentSshConfigHosts}) are marked and skipped while
 * "Skip hosts already present" is on (the default), so importing the same
 * config twice adds nothing; with it off, names collide-resolve within the
 * chosen folder (` (2)`, ` (3)`, …). A missing or empty config yields the
 * shared empty state; a config that exists but can't be read shows the
 * backend's reason and Try again ({@link SshConfigReadFailure}, #9366), the
 * same failure state as the editor's host picker.
 */
export function BulkSshImportDialog({
  open,
  onOpenChange,
  folders,
  existingConnections,
  onImport,
}: BulkSshImportDialogProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folderId, setFolderId] = useState<string>(ROOT_FOLDER_VALUE);
  const [skipExisting, setSkipExisting] = useState(true);
  // Bumped by Try again to read the config again (#9366).
  const [attempt, setAttempt] = useState(0);

  const baseId = useId();

  const folderOptions = useMemo(() => importFolderOptions(folders), [folders]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setState({ status: "loading" });
    setSelected(new Set());
    setFolderId(ROOT_FOLDER_VALUE);
    setSkipExisting(true);
    importSshConfigConnections()
      .then((connections) => {
        if (cancelled) return;
        const list = connections ?? [];
        setState({ status: "ready", connections: list });
        // Start with every host selected, like the other importers (#6698),
        // except a ProxyCommand host (#7756): imported it would connect
        // directly instead of through the user's proxy, so it is opt-in.
        setSelected(new Set(list.filter((c) => !c.proxyCommand).map((c) => c.name)));
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: "error", reason: errorMessage(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [open, attempt]);

  const connections = useMemo(() => (state.status === "ready" ? state.connections : []), [state]);
  const present = useMemo(
    () =>
      skipExisting
        ? presentSshConfigHosts(connections, resolveImportFolderId(folderId), existingConnections)
        : new Set<string>(),
    [skipExisting, connections, folderId, existingConnections]
  );
  // A host already in the folder is not offered (#8111): its box is unticked
  // and disabled, and the count and Import only cover the hosts that are new.
  const importable = connections.filter((c) => !present.has(c.name));
  // What Import would add: the ticked hosts that are not already there.
  const toImport = importable.filter((c) => selected.has(c.name));
  // What "Select all" ticks: every new host except a ProxyCommand one (#7820),
  // which imported connects directly and so is only ticked one at a time.
  const selectable = importable.filter((c) => !c.proxyCommand);
  const heldBackCount = importable.filter((c) => c.proxyCommand && !selected.has(c.name)).length;
  const directCount = toImport.filter((c) => c.proxyCommand).length;
  const selectableTicked = selectable.filter((c) => selected.has(c.name)).length;
  const heldBackId = `${baseId}-held-back`;
  const summaryId = `${baseId}-summary`;

  const toggleOne = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const selectAll = (checked: boolean) => {
    // Ticking keeps any ProxyCommand host the user already ticked on purpose.
    setSelected((prev) =>
      checked ? new Set([...prev, ...selectable.map((c) => c.name)]) : new Set()
    );
  };

  const handleImport = () => {
    if (toImport.length === 0) return;
    const built = buildBulkSshConnections(
      toImport,
      resolveImportFolderId(folderId),
      existingConnections
    );
    onImport(built);
    onOpenChange(false);
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Import from ~/.ssh/config"
      description="Select hosts from your OpenSSH client config and create saved SSH connections in a folder."
      size="lg"
      data-testid="bulk-ssh-import-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} data-testid="bulk-ssh-cancel">
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleImport}
            disabled={toImport.length === 0}
            // The summary line says why Import is disabled (#8111).
            aria-describedby={toImport.length === 0 ? summaryId : undefined}
            data-testid="bulk-ssh-import"
          >
            {toImport.length > 0 ? `Import ${toImport.length}` : "Import"}
          </Button>
        </>
      }
    >
      {state.status === "loading" && (
        <p className="ssh-config-import__status" data-testid="bulk-ssh-import-loading">
          Reading {SSH_CONFIG_FILE}…
        </p>
      )}

      {state.status === "error" && (
        <SshConfigReadFailure
          reason={state.reason}
          onRetry={() => setAttempt((n) => n + 1)}
          testIdPrefix="bulk-ssh-import"
        />
      )}

      {state.status === "ready" && connections.length === 0 && (
        <SshConfigEmpty
          title={`No hosts were found in ${SSH_CONFIG_FILE}.`}
          testIdPrefix="bulk-ssh-import"
        />
      )}

      {state.status === "ready" && connections.length > 0 && (
        <div className="bulk-ssh-import">
          <div className="bulk-ssh-import__folder">
            <label className="bulk-ssh-import__folder-label" htmlFor="bulk-ssh-import-folder">
              Import into
            </label>
            <Select
              value={folderId}
              onChange={setFolderId}
              options={folderOptions}
              aria-label="Target folder"
              data-testid="bulk-ssh-import-folder"
            />
          </div>

          <label className="bulk-ssh-import__option">
            <Checkbox
              checked={skipExisting}
              onCheckedChange={(checked) => setSkipExisting(checked === true)}
              aria-label="Skip hosts that already exist"
              data-testid="bulk-ssh-import-dedupe"
            />
            <span className="bulk-ssh-import__option-label">
              Skip hosts already present in the target folder
            </span>
          </label>

          <PickAllHeader
            total={selectable.length}
            ticked={selectableTicked}
            onCheckedChange={selectAll}
            noun={HOSTS}
            label={
              importable.length === 0
                ? "Nothing new to import"
                : pickCountLabel(toImport.length, importable.length, HOSTS)
            }
            aria-label={
              heldBackCount > 0 || directCount > 0
                ? "Select all hosts without ProxyCommand"
                : "Select all hosts"
            }
            aria-describedby={heldBackCount > 0 ? heldBackId : undefined}
            testIdPrefix="bulk-ssh-import"
          />
          <p
            id={summaryId}
            className="bulk-ssh-import__summary"
            data-testid="bulk-ssh-import-summary"
          >
            {importSummary(toImport.length, present.size, importable.length, directCount)}
          </p>
          {heldBackCount > 0 && (
            <p
              id={heldBackId}
              className="bulk-ssh-import__held-back"
              data-testid="bulk-ssh-import-held-back"
            >
              <MEANING_ICONS.warning
                className={`bulk-ssh-import__held-back-icon ${MEANING_TONE_CLASS.warning}`}
                aria-hidden="true"
              />
              <span>{heldBackSummary(heldBackCount)}</span>
            </p>
          )}

          <ul className="ssh-config-import__list" data-testid="bulk-ssh-import-list">
            {connections.map((conn, index) => {
              const isPresent = present.has(conn.name);
              const isSelected = !isPresent && selected.has(conn.name);
              // The checkbox keeps a short name; the target, the warnings and
              // the "already present" marker are its description (#7820).
              const rowId = `${baseId}-row-${index}`;
              const describedBy = [
                `${rowId}-target`,
                hasSshConfigImportWarnings(conn) ? `${rowId}-warnings` : null,
                isPresent ? `${rowId}-present` : null,
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <li key={conn.name}>
                  {/* A host already there is muted and cannot be ticked (#8111),
                      the same skipped row as the inventory importer's. */}
                  <label
                    className={`bulk-ssh-import__row${isPresent ? " bulk-ssh-import__row--skipped" : ""}`}
                    data-skipped={isPresent || undefined}
                    data-testid={`bulk-ssh-import-host-${conn.name}`}
                  >
                    <Checkbox
                      checked={isSelected}
                      disabled={isPresent}
                      onCheckedChange={() => toggleOne(conn.name)}
                      aria-label={`Select ${conn.name}`}
                      aria-describedby={describedBy}
                      data-testid={`bulk-ssh-import-check-${conn.name}`}
                    />
                    <span className="ssh-config-import__row-text">
                      <span className="ssh-config-import__row-name">{conn.name}</span>
                      <span id={`${rowId}-target`} className="ssh-config-import__row-chain">
                        {targetSummary(conn)}
                        {importRouteSuffix(conn)}
                      </span>
                      <SshConfigImportWarnings connection={conn} id={`${rowId}-warnings`} />
                      {isPresent && (
                        <span
                          id={`${rowId}-present`}
                          className="bulk-ssh-import__present"
                          data-testid={`bulk-ssh-import-present-${conn.name}`}
                        >
                          {PRESENT_SKIPPED_LABEL}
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
