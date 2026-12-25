import { useCallback, useEffect, useMemo, useState } from "react";
import { FileSearch, FolderOpen } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Button, EmptyState, Modal, Select, Spinner, TruncatedText, toast } from "@/components/ui";
import { pathTailStart } from "@/components/Sidebar/agentSetupPathCut";
import type {
  AppSettings,
  ConnectionFolder,
  MobaxtermGlobalAppearance,
  MobaxtermHostKey,
  MobaxtermSession,
  SavedConnection,
} from "@/types/connection";
import {
  discoverMobaxtermConfigs,
  importMobaxtermHostKeys,
  previewMobaxtermImport,
} from "@/services/api";
import { open as openFileDialog } from "@/services/nativeDialog";
import { withLoggedFallback } from "@/utils/loggedFallback";
import {
  buildMobaxtermImportPlan,
  isImportable,
  presentImportSessions,
} from "@/services/mobaxtermImport";
import {
  applyMobaxtermGlobalAppearance,
  type GlobalAppearanceOptIn,
} from "@/services/mobaxtermGlobalAppearance";
import {
  importFolderOptions,
  resolveImportFolderId,
  ROOT_FOLDER_VALUE,
} from "@/services/sshConfigImport";
import { MobaxtermGlobalAppearanceSection } from "./MobaxtermGlobalAppearanceSection";
import { MobaxtermHostKeyList } from "./MobaxtermHostKeyList";
import { replaceSessions } from "@/services/importLocalPaths";
import { MobaxtermSessionList } from "./MobaxtermSessionList";
import { useImportSessionSelection } from "./useImportSessionSelection";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import { reportHostKeyImportFailed, reportHostKeys } from "./hostKeyImportReport";
import "../Sidebar/BulkSshImportDialog.css";
import "./MobaxtermImportDialog.css";

interface MobaxtermImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Folders offered as import targets (root is always added first). */
  folders: ConnectionFolder[];
  /** Existing connections, used for per-folder name-collision handling. */
  existingConnections: SavedConnection[];
  /** Persist the new folders (parents first), then the connections. */
  onImport: (folders: ConnectionFolder[], connections: SavedConnection[]) => Promise<void>;
  /** termiHub's current settings (theme names, before values of #4880). */
  settings: AppSettings;
  /** Persist settings changed by the global-appearance opt-ins (#4880). */
  onApplySettings: (settings: AppSettings) => Promise<void>;
}

type LoadState =
  | { status: "discovering" }
  | { status: "no-source" }
  | { status: "loading"; path: string }
  | {
      status: "ready";
      path: string;
      sessions: MobaxtermSession[];
      hostKeys: MobaxtermHostKey[];
      globalAppearance: MobaxtermGlobalAppearance | null;
      notes: string[];
    }
  | { status: "error"; path: string; message: string };

/** The file kinds MobaXterm stores sessions in. */
const MOBAXTERM_FILTERS = [{ name: "MobaXterm sessions", extensions: ["ini", "mxtsessions"] }];

/** A readable message from a rejected backend call. */
function describeError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

/** Nothing from MobaXterm's global appearance is applied until opted in. */
const NO_APPEARANCE_OPT_IN: GlobalAppearanceOptIn = { theme: false, appearance: false };

/**
 * Import saved sessions from MobaXterm (#4850). On open it looks for a local
 * MobaXterm configuration (Windows: installed edition / Documents) and previews
 * the first one found; on every OS the user can pick a `MobaXterm.ini` or
 * `.mxtsessions` file instead. The preview lists each session with its type,
 * target and folder — importable ones selectable (all selected by default),
 * the rest with the reason they are skipped. Importing recreates MobaXterm's
 * folder tree under the chosen target folder; names collide-resolve within
 * each folder like the `~/.ssh/config` import. Sessions already in termiHub
 * (#6812) are marked and start unticked; ticking them imports a copy.
 * Passwords are never imported.
 * MobaXterm's accepted SSH host keys (#4852) are listed too and trusted only
 * when the user opts in; conflicting or invalid keys are shown and skipped.
 * MobaXterm's global colours, font and cursor (#4880) are offered the same
 * way: a new custom theme and the global font/cursor settings, each behind its
 * own opt-in, with the font/cursor changes shown as before → after.
 */
export function MobaxtermImportDialog({
  open,
  onOpenChange,
  folders,
  existingConnections,
  onImport,
  settings,
  onApplySettings,
}: MobaxtermImportDialogProps) {
  const [state, setState] = useState<LoadState>({ status: "discovering" });
  const [folderId, setFolderId] = useState<string>(ROOT_FOLDER_VALUE);
  // Host keys are trust anchors: never imported without this explicit opt-in.
  const [importHostKeys, setImportHostKeys] = useState(false);
  // A result raised while the dialog is open lands in its status line and
  // vanishes with it (#5830), so it is raised once the dialog closed (#6718).
  const afterClose = useToastAfterClose(open);
  // Appearance is the user's own setup: never changed without these opt-ins.
  const [appearanceOptIn, setAppearanceOptIn] =
    useState<GlobalAppearanceOptIn>(NO_APPEARANCE_OPT_IN);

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
    async (path: string, isCancelled: () => boolean) => {
      setState({ status: "loading", path });
      try {
        const preview = await previewMobaxtermImport(path);
        if (isCancelled()) return;
        const sessions = preview.sessions ?? [];
        resetSelection(sessions.filter(isImportable));
        setImportHostKeys(false);
        setAppearanceOptIn(NO_APPEARANCE_OPT_IN);
        setState({
          status: "ready",
          path,
          sessions,
          hostKeys: preview.hostKeys ?? [],
          globalAppearance: preview.globalAppearance ?? null,
          notes: preview.notes ?? [],
        });
      } catch (err) {
        if (!isCancelled()) setState({ status: "error", path, message: describeError(err) });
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
      discoverMobaxtermConfigs(),
      [],
      "mobaxterm_import",
      "look for a MobaXterm configuration"
    ).then((found) => {
      if (cancelled) return;
      const first = found?.[0];
      if (first) void loadPreview(first.path, isCancelled);
      else setState({ status: "no-source" });
    });
    return () => {
      cancelled = true;
    };
  }, [open, loadPreview, resetSelection]);

  const handleChooseFile = async () => {
    const picked = await openFileDialog({ multiple: false, filters: MOBAXTERM_FILTERS });
    if (typeof picked !== "string") return;
    await loadPreview(picked, () => false);
  };

  const skipped = sessions.filter((s) => !isImportable(s));
  const hostKeys = state.status === "ready" ? state.hostKeys : [];
  const newHostKeys = hostKeys.filter((k) => k.status === "new" && k.fingerprint);
  const trustCount = importHostKeys ? newHostKeys.length : 0;
  const globalAppearance = state.status === "ready" ? state.globalAppearance : null;
  const appearanceUpdate = globalAppearance
    ? applyMobaxtermGlobalAppearance(settings, globalAppearance, appearanceOptIn)
    : null;

  const sourcePath = "path" in state ? state.path : null;

  const handleImport = async () => {
    const chosen = importable.filter((s) => selected.has(s.key));
    if (chosen.length === 0 && trustCount === 0 && !appearanceUpdate) return;
    if (chosen.length > 0) {
      const plan = buildMobaxtermImportPlan(
        chosen,
        resolveImportFolderId(folderId),
        folders,
        existingConnections
      );
      await onImport(plan.folders, plan.connections);
    }
    if (trustCount > 0 && sourcePath) {
      const selections = newHostKeys.map((k) => ({ id: k.id, fingerprint: k.fingerprint ?? "" }));
      try {
        const result = await importMobaxtermHostKeys(sourcePath, selections);
        afterClose(() => reportHostKeys(result, "MobaXterm"));
      } catch (err) {
        afterClose(() => reportHostKeyImportFailed(err, "MobaXterm"));
      }
    }
    if (appearanceUpdate) await applyAppearance(appearanceUpdate.settings);
    onOpenChange(false);
  };

  const applyAppearance = async (next: AppSettings) => {
    try {
      await onApplySettings(next);
    } catch (err) {
      toast.failure({ title: "Couldn't apply MobaXterm's appearance", reason: describeError(err) });
    }
  };

  const canImport =
    state.status === "ready" && (selected.size > 0 || trustCount > 0 || appearanceUpdate !== null);
  const submitLabel = !canImport
    ? "Import"
    : selected.size > 0
      ? `Import ${selected.size}`
      : trustCount > 0
        ? "Import host keys"
        : "Apply appearance";

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Import from MobaXterm"
      description="Bring your saved MobaXterm sessions into termiHub, folders included. Passwords are not imported."
      size="lg"
      data-testid="mobaxterm-import-dialog"
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            data-testid="mobaxterm-import-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleImport}
            disabled={!canImport}
            data-testid="mobaxterm-import-submit"
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      <div className="mobaxterm-import">
        {state.status !== "discovering" && (
          <div className="mobaxterm-import__source" data-testid="mobaxterm-import-source">
            <span className="mobaxterm-import__source-text">
              <span className="mobaxterm-import__source-label">
                {sourcePath ? "Reading sessions from" : "No MobaXterm configuration was found"}
              </span>
              <span
                className="mobaxterm-import__source-path"
                data-testid="mobaxterm-import-source-path"
              >
                {/* Cut in the middle, so the file name stays and the full path
                    is in the tooltip, as the inventory importer (#7548). */}
                {sourcePath ? (
                  <TruncatedText tailStart={pathTailStart(sourcePath)} tooltip={sourcePath}>
                    {sourcePath}
                  </TruncatedText>
                ) : (
                  "Choose a MobaXterm.ini or an exported .mxtsessions file."
                )}
              </span>
            </span>
            <Button
              variant="secondary"
              size="sm"
              icon={<FolderOpen size={ICON_SIZE.sm} aria-hidden />}
              onClick={handleChooseFile}
              // The new file's sessions are the feedback; the green success
              // flash read as a stray outline variant (import-2, #7524).
              successFlash={false}
              data-testid="mobaxterm-import-choose-file"
            >
              {sourcePath ? "Choose another file…" : "Choose file…"}
            </Button>
          </div>
        )}

        {(state.status === "discovering" || state.status === "loading") && (
          <p className="ssh-config-import__status" data-testid="mobaxterm-import-loading">
            <Spinner size="sm" label={null} />{" "}
            {state.status === "discovering"
              ? "Looking for MobaXterm…"
              : "Reading MobaXterm sessions…"}
          </p>
        )}

        {state.status === "error" && (
          <EmptyState
            variant="panel"
            tone="failure"
            icon={<MEANING_ICONS.failure size={ICON_SIZE.lg} aria-hidden />}
            title="Could not read that file."
            description={state.message}
            announce="alert"
            data-testid="mobaxterm-import-error"
          />
        )}

        {state.status === "ready" &&
          sessions.length === 0 &&
          hostKeys.length === 0 &&
          !globalAppearance && (
            <EmptyState
              variant="panel"
              icon={<FileSearch size={ICON_SIZE.lg} aria-hidden />}
              title="No saved MobaXterm sessions were found in this file."
              data-testid="mobaxterm-import-empty"
            />
          )}

        {state.status === "ready" && state.notes.length > 0 && (
          <ul className="mobaxterm-import__file-notes" data-testid="mobaxterm-import-file-notes">
            {state.notes.map((note) => (
              <li key={note} className="mobaxterm-import__note">
                <MEANING_ICONS.warning
                  className={MEANING_TONE_CLASS.warning}
                  size={ICON_SIZE.xs}
                  aria-hidden
                />
                {note}
              </li>
            ))}
          </ul>
        )}

        {state.status === "ready" && sessions.length > 0 && (
          <>
            {importable.length > 0 && (
              <div className="bulk-ssh-import__folder">
                <label className="bulk-ssh-import__folder-label" htmlFor="mobaxterm-import-folder">
                  Import into
                </label>
                <Select
                  value={folderId}
                  onChange={setFolderId}
                  options={folderOptions}
                  aria-label="Target folder"
                  data-testid="mobaxterm-import-folder"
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
            />
          </>
        )}

        {state.status === "ready" && (
          <MobaxtermHostKeyList
            hostKeys={hostKeys}
            importNew={importHostKeys}
            onImportNewChange={setImportHostKeys}
          />
        )}

        {globalAppearance && (
          <MobaxtermGlobalAppearanceSection
            global={globalAppearance}
            settings={settings}
            optIn={appearanceOptIn}
            onOptInChange={setAppearanceOptIn}
          />
        )}
      </div>
    </Modal>
  );
}
