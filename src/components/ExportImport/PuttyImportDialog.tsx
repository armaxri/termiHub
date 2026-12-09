import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, FileSearch, FolderOpen } from "lucide-react";
import { Button, EmptyState, Modal, Select, Spinner, toast } from "@/components/ui";
import type {
  ConnectionFolder,
  HostKeyImportResult,
  MobaxtermHostKey,
  MobaxtermSession,
  SavedConnection,
} from "@/types/connection";
import { discoverPuttySessions, importPuttyHostKeys, previewPuttyImport } from "@/services/api";
import { open as openFileDialog } from "@/services/nativeDialog";
import { withLoggedFallback } from "@/utils/loggedFallback";
import {
  buildMobaxtermImportPlan,
  isImportable,
  presentImportSessions,
} from "@/services/mobaxtermImport";
import {
  importFolderOptions,
  resolveImportFolderId,
  ROOT_FOLDER_VALUE,
} from "@/services/sshConfigImport";
import { MobaxtermHostKeyList } from "./MobaxtermHostKeyList";
import { replaceSessions } from "@/services/importLocalPaths";
import { MobaxtermSessionList } from "./MobaxtermSessionList";
import { useImportSessionSelection } from "./useImportSessionSelection";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import "../Sidebar/BulkSshImportDialog.css";
import "./MobaxtermImportDialog.css";

interface PuttyImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Folders offered as import targets (root is always added first). */
  folders: ConnectionFolder[];
  /** Existing connections, used for per-folder name-collision handling. */
  existingConnections: SavedConnection[];
  /** Persist the new folders (none for PuTTY), then the connections. */
  onImport: (folders: ConnectionFolder[], connections: SavedConnection[]) => Promise<void>;
}

/** Where the previewed sessions come from: a `.reg` file, or this computer. */
type Source = { path: string | null; label: string };

type LoadState =
  | { status: "discovering" }
  | { status: "no-source" }
  | { status: "loading"; source: Source }
  | {
      status: "ready";
      source: Source;
      sessions: MobaxtermSession[];
      hostKeys: MobaxtermHostKey[];
    }
  | { status: "error"; source: Source; message: string };

/** The file kind a registry export is saved as. */
const REG_FILTERS = [{ name: "Registry export", extensions: ["reg"] }];

/** PuTTY's registry key, shown while reading this computer's sessions. */
const REGISTRY_LABEL = "HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY";

/** A readable message from a rejected backend call. */
function describeError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

/** Surface the outcome of the host-key import. */
function reportHostKeys(result: HostKeyImportResult) {
  const n = result.imported;
  // toast-policy: off-screen — the trusted host keys are not listed here
  if (n > 0) toast.success(`Trusted ${n} SSH host ${n === 1 ? "key" : "keys"} from PuTTY.`);
  if (result.skipped.length > 0) {
    toast.error(`${result.skipped.length} host keys were not imported.`, {
      description: result.skipped.join("\n"),
    });
  }
}

/**
 * Import saved sessions from PuTTY (#6583). On Windows it reads PuTTY's saved
 * sessions from this computer's registry when there are any; on every OS the
 * user can pick a `.reg` export instead (to migrate from another machine). The
 * preview reuses the MobaXterm import's lists: each session with its type and
 * target — importable ones selectable (all selected by default), the rest with
 * the reason they are skipped — and PuTTY's accepted SSH host keys, trusted only
 * behind an explicit opt-in. PuTTY has no folders, so every session lands in
 * the chosen target folder. Sessions already in that folder (#6812) are marked
 * and start unticked; ticking them imports a copy. Passwords are never imported.
 */
export function PuttyImportDialog({
  open,
  onOpenChange,
  folders,
  existingConnections,
  onImport,
}: PuttyImportDialogProps) {
  const [state, setState] = useState<LoadState>({ status: "discovering" });
  const [folderId, setFolderId] = useState<string>(ROOT_FOLDER_VALUE);
  // Host keys are trust anchors: never imported without this explicit opt-in.
  const [importHostKeys, setImportHostKeys] = useState(false);
  // A result raised while the dialog is open lands in its status line and
  // vanishes with it (#5830), so it is raised once the dialog closed (#6718).
  const afterClose = useToastAfterClose(open);

  const folderOptions = useMemo(() => importFolderOptions(folders), [folders]);
  const sessions = useMemo(() => (state.status === "ready" ? state.sessions : []), [state]);
  const importable = useMemo(() => sessions.filter(isImportable), [sessions]);
  // Sessions already in the target folder start unticked (#6812).
  const present = useMemo(
    () =>
      presentImportSessions(
        importable,
        resolveImportFolderId(folderId),
        folders,
        existingConnections
      ),
    [importable, folderId, folders, existingConnections]
  );
  const {
    chosen: selected,
    reset: resetSelection,
    toggle,
    toggleAll,
    setCopyAll,
  } = useImportSessionSelection(importable, present);

  // "Look for them in…" re-pointed missing key files (#7196).
  const handleSessionsChange = useCallback(
    (updated: MobaxtermSession[]) =>
      setState((prev) =>
        prev.status === "ready"
          ? { ...prev, sessions: replaceSessions(prev.sessions, updated) }
          : prev
      ),
    []
  );

  const loadPreview = useCallback(
    async (source: Source, isCancelled: () => boolean) => {
      setState({ status: "loading", source });
      try {
        const preview = await previewPuttyImport(source.path);
        if (isCancelled()) return;
        const sessions = preview.sessions ?? [];
        resetSelection(sessions.filter(isImportable));
        setImportHostKeys(false);
        setState({ status: "ready", source, sessions, hostKeys: preview.hostKeys ?? [] });
      } catch (err) {
        if (!isCancelled()) setState({ status: "error", source, message: describeError(err) });
      }
    },
    [resetSelection]
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const isCancelled = () => cancelled;
    setState({ status: "discovering" });
    resetSelection([]);
    setFolderId(ROOT_FOLDER_VALUE);
    void withLoggedFallback(
      discoverPuttySessions(),
      0,
      "putty_import",
      "look for saved PuTTY sessions"
    ).then((count) => {
      if (cancelled) return;
      if ((count ?? 0) > 0) void loadPreview({ path: null, label: REGISTRY_LABEL }, isCancelled);
      else setState({ status: "no-source" });
    });
    return () => {
      cancelled = true;
    };
  }, [open, loadPreview, resetSelection]);

  const handleChooseFile = async () => {
    const picked = await openFileDialog({ multiple: false, filters: REG_FILTERS });
    if (typeof picked !== "string") return;
    await loadPreview({ path: picked, label: picked }, () => false);
  };

  const skipped = sessions.filter((s) => !isImportable(s));
  const hostKeys = state.status === "ready" ? state.hostKeys : [];
  const newHostKeys = hostKeys.filter((k) => k.status === "new" && k.fingerprint);
  const trustCount = importHostKeys ? newHostKeys.length : 0;
  const source = "source" in state ? state.source : null;

  const handleImport = async () => {
    const chosen = importable.filter((s) => selected.has(s.key));
    if (chosen.length === 0 && trustCount === 0) return;
    if (chosen.length > 0) {
      const plan = buildMobaxtermImportPlan(
        chosen,
        resolveImportFolderId(folderId),
        folders,
        existingConnections
      );
      await onImport(plan.folders, plan.connections);
    }
    if (trustCount > 0 && source) {
      const selections = newHostKeys.map((k) => ({ id: k.id, fingerprint: k.fingerprint ?? "" }));
      try {
        const result = await importPuttyHostKeys(source.path, selections);
        afterClose(() => reportHostKeys(result));
      } catch (err) {
        toast.failure({ title: "Couldn't import the PuTTY host keys", reason: describeError(err) });
      }
    }
    onOpenChange(false);
  };

  const canImport = state.status === "ready" && (selected.size > 0 || trustCount > 0);
  const submitLabel = !canImport
    ? "Import"
    : selected.size > 0
      ? `Import ${selected.size}`
      : "Import host keys";

  const sourceHeading = !source
    ? "No saved PuTTY sessions were found on this computer"
    : source.path === null
      ? "Reading saved sessions from this computer"
      : "Reading sessions from";

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Import from PuTTY"
      description="Bring your saved PuTTY sessions into termiHub. Passwords are not imported."
      size="lg"
      data-testid="putty-import-dialog"
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            data-testid="putty-import-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleImport}
            disabled={!canImport}
            data-testid="putty-import-submit"
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      <div className="mobaxterm-import">
        {state.status !== "discovering" && (
          <div className="mobaxterm-import__source" data-testid="putty-import-source">
            <span className="mobaxterm-import__source-text">
              <span className="mobaxterm-import__source-label">{sourceHeading}</span>
              <span className="mobaxterm-import__source-path" title={source?.label}>
                {source?.label ?? `Choose a .reg export of ${REGISTRY_LABEL}.`}
              </span>
            </span>
            <Button
              variant="secondary"
              size="sm"
              icon={<FolderOpen size={ICON_SIZE.sm} aria-hidden />}
              onClick={handleChooseFile}
              data-testid="putty-import-choose-file"
            >
              {source ? "Choose a .reg file…" : "Choose file…"}
            </Button>
          </div>
        )}

        {(state.status === "discovering" || state.status === "loading") && (
          <p className="ssh-config-import__status" data-testid="putty-import-loading">
            <Spinner size="sm" label={null} />{" "}
            {state.status === "discovering" ? "Looking for PuTTY…" : "Reading PuTTY sessions…"}
          </p>
        )}

        {state.status === "error" && (
          <EmptyState
            variant="panel"
            icon={<AlertTriangle size={ICON_SIZE.lg} aria-hidden />}
            title="Could not read the PuTTY sessions."
            description={state.message}
            role="alert"
            data-testid="putty-import-error"
          />
        )}

        {state.status === "ready" && sessions.length === 0 && hostKeys.length === 0 && (
          <EmptyState
            variant="panel"
            icon={<FileSearch size={ICON_SIZE.lg} aria-hidden />}
            title="No saved PuTTY sessions were found here."
            data-testid="putty-import-empty"
          />
        )}

        {state.status === "ready" && sessions.length > 0 && (
          <>
            {importable.length > 0 && (
              <div className="bulk-ssh-import__folder">
                <label className="bulk-ssh-import__folder-label" htmlFor="putty-import-folder">
                  Import into
                </label>
                <Select
                  value={folderId}
                  onChange={setFolderId}
                  options={folderOptions}
                  aria-label="Target folder"
                  data-testid="putty-import-folder"
                />
              </div>
            )}
            <MobaxtermSessionList
              importable={importable}
              skipped={skipped}
              selected={selected}
              present={present}
              onToggle={toggle}
              onToggleAll={toggleAll}
              onCopyAll={setCopyAll}
              onSessionsChange={handleSessionsChange}
              testIdPrefix="putty-import"
            />
          </>
        )}

        {state.status === "ready" && (
          <MobaxtermHostKeyList
            hostKeys={hostKeys}
            importNew={importHostKeys}
            onImportNewChange={setImportHostKeys}
            testIdPrefix="putty-import"
          />
        )}
      </div>
    </Modal>
  );
}
