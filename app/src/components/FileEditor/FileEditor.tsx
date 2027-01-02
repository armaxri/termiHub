import { displayAddress } from "@/utils/rawPath";
import { useState, useEffect, useRef, useCallback, useId, useMemo } from "react";
import Editor, { loader } from "@monaco-editor/react";
// Before any editor exists: route Monaco workers to bundled files, not data: URLs (#3632).
import "@/utils/monacoEnvironment";
import * as monaco from "monaco-editor";
import { Save, FileEdit, Lock, ShieldCheck, Copy, Info } from "lucide-react";
import { Badge, Button, ConfirmDialog, UnsavedChangesDialog, toast } from "@/components/ui";
import { Tooltip } from "@/components/ui/Tooltip";
import { useEditorSave } from "@/hooks/useEditorSave";
import {
  EDITOR_SAVE_UNAVAILABLE,
  SAVE_COMPARING_INSTEAD,
  SAVE_COPY_INSTEAD,
  SAVE_FAILED,
  SAVE_QUESTION_CANCELLED,
  SAVE_RELOADED_INSTEAD,
  type EditorSaveResult,
} from "@/utils/editorSave";
import { save } from "@/services/nativeDialog";
import { EditorTabMeta, EditorStatus } from "@/types/terminal";
import { useAppStore, deriveEditorHostLabel } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { resolveLanguage } from "@/utils/languageMapping";
import { useDebouncedCallback } from "@/hooks/useDebounce";
import { suggestedSaveCopyPath } from "@/utils/saveCopyPath";
import { getAvailableLanguages } from "@/utils/monacoLanguages";
import { editorModelPath, isEditorModelOfTab } from "@/utils/editorModelPath";
import { isTabInWindow } from "@/utils/tabInWindow";
import { getMonacoTheme } from "@/utils/monacoCustomLanguages";
import { openMonacoLink } from "@/utils/safeOpenExternal";
import { getCurrentTheme, onThemeChange } from "@/themes";
import {
  localReadFileBytes,
  localStat,
  localWriteFile,
  watchLocalFile,
  unwatchLocalFile,
  sessionReadFile,
  sessionStat,
  sessionWriteFile,
  sessionCheckWritable,
  sessionHasExecCapability,
  sessionWriteFileElevated,
  sessionRealpath,
  storeCredential,
  resolveCredential,
  type ElevatedWriteResult,
} from "@/services/api";
import type { Writability } from "@/types/connection";
import { onLocalFileChanged } from "@/services/events";
import { SudoPromptDialog, type SudoAuthorizeOptions } from "./SudoPromptDialog";
import { SaveCopyDialog, type SaveCopyTarget } from "./SaveCopyDialog";
import { isAlreadyExistsError } from "@/utils/fileDragMove";
import { SaveErrorBanner } from "./SaveErrorBanner";
import { FileConflictBanner } from "./FileConflictBanner";
import { FileGoneBanner } from "./FileGoneBanner";
import { CompareDialog } from "./CompareDialog";
import { useEditorFontOptions } from "./editorFont";
import { SaveGuardDialog, type SaveGuardKind } from "./SaveGuardDialog";
import { fileLocation, isFileGoneFailure } from "./externalChange";
import { readOnlyRoute, saveWithSudoTitle } from "./readOnly";
import { closeSaveBlocked } from "./closeSaveBlocked";
import { EditorLoadError } from "./EditorLoadError";
import { EditorBinaryFile } from "./EditorBinaryFile";
import { EditorAdvisoryNotice, FTP_EDIT_LIMITS, type EditorAdvisory } from "./EditorAdvisoryNotice";
import { EditorLargeFileGuard } from "./EditorLargeFileGuard";
import { EditorLoadingPane } from "./EditorLoadingPane";
import {
  editorRevealKey,
  revealInEditor,
  subscribeEditorReveal,
  takeEditorReveal,
} from "./editorReveal";
import { LargeReloadNotice } from "./LargeReloadNotice";
import {
  detectLineEndings,
  dominantLineEnding,
  probeFileBytes,
  textForDisk,
  type ProbedFile,
  type TextFile,
} from "@/utils/fileTextProbe";
import { useSessionFileDownloader } from "@/hooks/useSessionFileDownloader";
import { FileMoveConflictDialog } from "@/components/Sidebar/FileMoveConflictDialog";
import { EditorLinkBadge } from "./EditorLinkBadge";
import { EditorLinkBanner } from "./EditorLinkBanner";
import { EditorFilePath } from "./EditorFilePath";
import { useRemoteEditorLink, panelIdOfTab } from "./useRemoteEditorLink";
import {
  describeEditorFailure,
  hostFromLabel,
  remoteStatChanged,
  type EditorFailure,
  type RemoteStat,
} from "./remoteEditorSafety";
import {
  tagMonacoInput,
  tagMonacoSurface,
  testInputEditorOptions,
  moveEditorCursor,
} from "./editorInput";
import { isTestBridgeEnabled } from "@/testbridge/testMode";
import { fireAndForget, frontendLog, frontendError } from "@/utils/frontendLog";
import { saveAfterStorageChoice } from "@/utils/credentialStorageChoice";
import {
  handBackEditorBuffer,
  hasEditorBuffer,
  readEditorBuffer,
  registerEditorBuffer,
  stashCarriedBuffer,
  takeCarriedBuffer,
} from "@/utils/editorBufferRegistry";
import "./FileEditor.css";
import { errorMessage } from "@/utils/errorMessage";
import { getBasename } from "@/utils/paths";
import { withActionAccelerator } from "@/services/keybindings";
import { registerEditorCommandTarget, type EditorCommandTarget } from "@/services/editorCommands";
import { createEditorCommandTarget, releaseMonacoKeys } from "./editorCommandTarget";
import { EditorContextMenu } from "./EditorContextMenu";
import { showFileInFolder } from "@/utils/showFileInFolder";
import { clock } from "@/utils/clock";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { quoteName } from "@/utils/joinWords";
/** Maximum number of sudo-password attempts before falling back to the error banner. */
const MAX_SUDO_ATTEMPTS = 3;

/**
 * Poll interval for remote (SFTP / session) editor tabs' external-change
 * detection (#1627). Remote transports cannot use OS file-watching (which backs
 * the local path in #1620), so the open file is re-`stat`ed on this interval and
 * its `modified`/`size` compared to spot an out-of-band change.
 *
 * Chosen to stay lightweight: a stat is a single metadata round-trip, polling is
 * confined to the *focused, visible* editor tab (paused when the window is not
 * focused — see the poll effect), and only the currently-open file is watched.
 * At 4s that is 0.25 req/s per open remote editor — negligible next to
 * interactive SFTP browsing — while still reflecting a teammate's edit within a
 * few seconds. Kept a single constant so a future setting could gate/tune it
 * (the owner reserves whether remote polling should be opt-in — see #1627).
 */
export const REMOTE_POLL_INTERVAL_MS = 4000;

/**
 * Large-file guard threshold.
 *
 * Opening a file loads its entire contents into a single JS string and hands it
 * to Monaco (which builds its own model/tokenizer state on top); for a remote
 * file the bytes additionally cross the Tauri IPC boundary as a JSON `number[]`,
 * inflating peak memory to several × the file size. Accidentally opening a big
 * log or data file (a double-click away) can therefore freeze or OOM the app.
 *
 * Above this size the editor refuses to load blindly: it `stat`s first and warns
 * the user, who stays in control and may open it anyway. 10 MiB comfortably
 * clears ordinary source / config / log files (no new friction for those) while
 * catching the multi-hundred-MB accidents the guard exists for.
 */
export const LARGE_FILE_THRESHOLD_BYTES = 10 * 1024 * 1024;

/** Why the open failed when the user cancelled the read (#8665). */
const LOAD_CANCELLED_REASON = "You cancelled opening it.";

// Use local monaco-editor package instead of CDN (important for Tauri/offline)
loader.config({ monaco });

// Route Monaco link clicks through the shared external-URL allowlist so links
// embedded in edited file content (attacker-influenceable on remote/SFTP files)
// can only open http(s)/mailto and never hand an arbitrary scheme to the OS
// opener. `registerLinkOpener` is a global Monaco registration, so it
// is installed exactly once regardless of how many editors mount.
let monacoLinkOpenerRegistered = false;
function registerSafeMonacoLinkOpener(): void {
  if (monacoLinkOpenerRegistered) return;
  // `registerLinkOpener` exists in production Monaco (>= 0.44) but not in the
  // lightweight monaco mock used by the vitest suite (nor in older Monaco), so
  // guard the call: no-op cleanly when the API is absent and never throw on
  // editor mount.
  if (typeof monaco.editor.registerLinkOpener !== "function") return;
  monacoLinkOpenerRegistered = true;
  monaco.editor.registerLinkOpener({ open: openMonacoLink });
}

/**
 * Read a file for the editor through whichever transport backs the tab: the
 * session layer (#1557) for a remote file, the local disk otherwise.
 *
 * Both reads are byte-oriented, and the one shared probe (`probeFileBytes`,
 * #8661) decides from the bytes whether the file is editable UTF-8 text (and
 * whether it carries a BOM), text in another encoding (read-only) or binary.
 * Nothing is decoded lossily, so a save can never write replacement
 * characters back over the original bytes.
 */
async function readEditorFile(sessionId: string | null, path: string): Promise<ProbedFile> {
  const bytes = sessionId ? await sessionReadFile(sessionId, path) : await localReadFileBytes(path);
  return probeFileBytes(bytes);
}

/** The text of a probed file, or null for a binary one. */
function textOf(file: ProbedFile): string | null {
  return file.kind === "text" ? file.text : null;
}

/** Write a file's text through the session layer, mirroring {@link readEditorFile}. */
async function sessionWriteFileContent(
  sessionId: string,
  path: string,
  content: string
): Promise<void> {
  // Saving the opened file replaces it by design (#7743).
  await sessionWriteFile(sessionId, path, new TextEncoder().encode(content), true);
}

/**
 * The SFTP-advanced file operations available to a remote editor tab, bound to
 * the session transport that backs it (#2420).
 *
 * A remote tab is backed by the protocol-agnostic session layer (`session_*`
 * commands — SSH, since the convergence #2422, plus FTP / Docker / agent). The
 * advanced affordances — writability probe, exec capability, elevated/sudo write,
 * realpath (home), save-a-copy — exist only for an **SFTP-backed**
 * session: the `session_*` ops resolve via the backend's `SftpFileBrowser` and
 * error for a byte-based backend (Docker / FTP / remote-agent). This handle
 * exposes exactly those ops with the session already bound, so the editor's
 * affordance code is transport-agnostic; it is `null` for local tabs, scratch
 * buffers, and byte-based session backends (which keep plain read/write only).
 */
interface RemoteAdvancedOps {
  checkWritable: (path: string) => Promise<Writability>;
  realpath: (path: string) => Promise<string>;
  writeElevated: (path: string, content: string, password: string) => Promise<ElevatedWriteResult>;
  /** Write `content` to `path`; an existing file is refused unless `overwrite` (#8662). */
  writeContent: (path: string, content: string, overwrite: boolean) => Promise<void>;
}

/**
 * What the status bar shows about the open file beyond Monaco's model: how it
 * was read (#8661), whether its line endings are still mixed and its name for
 * "Always open *.ext as …" (#8667).
 */
interface EditorFileStatus {
  encoding: string;
  encodingEditable: boolean;
  mixedEol: boolean;
  fileName?: string;
}

/**
 * Read current editor status from a Monaco editor instance.
 */
function readEditorStatus(
  editor: monaco.editor.IStandaloneCodeEditor,
  file: EditorFileStatus
): EditorStatus {
  const pos = editor.getPosition();
  const model = editor.getModel();
  const options = model?.getOptions();
  return {
    line: pos?.lineNumber ?? 1,
    column: pos?.column ?? 1,
    language: model?.getLanguageId() ?? "plaintext",
    availableLanguages: getAvailableLanguages(),
    eol: model?.getEOL() === "\r\n" ? "CRLF" : "LF",
    tabSize: (options?.tabSize ?? 4) as number,
    insertSpaces: (options?.insertSpaces ?? true) as boolean,
    ...file,
  };
}

/**
 * Write every line ending of `model` as `eol` and return its new text (#8667).
 * A mixed file's model is already normalised, so `setEOL` to the dominant
 * ending changes nothing in it; the caller adopts the returned text as the
 * buffer so the conversion still lands (and dirties the tab) either way.
 */
function applyEol(model: monaco.editor.ITextModel, eol: "LF" | "CRLF"): string {
  model.setEOL(
    eol === "CRLF" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF
  );
  return model.getValue();
}

interface FileEditorProps {
  tabId: string;
  meta: EditorTabMeta;
  isVisible: boolean;
  /**
   * When true, another FileEditor instance (the zoom overlay) is authoritative
   * for this tab. This instance stays mounted to keep owning the shared Monaco
   * model's lifecycle, but suppresses its side effects — the OS file watch, the
   * remote re-stat poll, and driving the global editor status bar — so the two
   * mounted instances do not run duplicate watches or fight over the singleton
   * status/actions.
   */
  supersededByZoom?: boolean;
}

/**
 * Outcome of a save attempt, used to gate "Save and close" so the tab is only
 * destroyed once the file was actually written:
 * - `saved` — the write completed; it is safe to close the tab.
 * - `failed` — the save did not happen (a permission/IO error, or a cancelled
 *   Save-As on a scratch buffer); the buffer is kept and any error banner is
 *   shown. Do NOT close the tab.
 * - `prompting` — an elevated (sudo) write needs the password dialog, which is
 *   now open; the close (if any) is deferred until that write actually resolves.
 *   Do NOT close the tab synchronously.
 * - `asking` — the file changed outside the editor or is gone, so the save
 *   stopped to ask (#8663); the close (if any) waits for the answer.
 */
type SaveOutcome = "saved" | "failed" | "prompting" | "asking";

/** A save's outcome as a bulk close dialog reports it (#9148). */
function saveResult(outcome: SaveOutcome): EditorSaveResult {
  switch (outcome) {
    case "saved":
      return { saved: true };
    case "asking":
      return { saved: false, reason: "The file changed on disk. Answer the editor's question." };
    case "prompting":
      return { saved: false, reason: "Enter the password in the editor to save it." };
    case "failed":
      return { saved: false, reason: SAVE_FAILED };
  }
}

/** Resolve and clear the waiting answer in `ref`, if any (#9254). */
function answerQuestion(
  ref: { current: ((result: EditorSaveResult) => void) | null },
  result: EditorSaveResult
): void {
  const answer = ref.current;
  ref.current = null;
  answer?.(result);
}

/** What a "Retry" on a failed reload runs again (#8663). */
type ReloadRetry = "auto" | "discard" | "large" | "compare";

/**
 * Built-in file editor using Monaco Editor.
 * Supports both local and remote (SFTP) files.
 */
export function FileEditor({ tabId, meta, isVisible, supersededByZoom = false }: FileEditorProps) {
  const setEditorDirty = useAppStore((s) => s.setEditorDirty);
  const setEditorStatus = useAppStore((s) => s.setEditorStatus);
  const setEditorActions = useAppStore((s) => s.setEditorActions);
  // Live mirror of `supersededByZoom` so the stable `handleEditorMount` callback
  // and its long-lived cursor listener can read the current value.
  const supersededRef = useRef(supersededByZoom);
  supersededRef.current = supersededByZoom;
  const projectedSettings = useProjectedSettings();
  // The Appearance font, the terminal's own resolution (#8719).
  const editorFont = useEditorFontOptions();
  const fileLanguageMappings = projectedSettings.fileLanguageMappings;
  const pendingCloseRequest = useAppStore((s) => s.pendingCloseRequest);
  const setPendingCloseRequest = useAppStore((s) => s.setPendingCloseRequest);
  const closeTab = useAppStore((s) => s.closeTab);
  const renameTab = useAppStore((s) => s.renameTab);
  // Subscribe to the theme setting so we re-derive the Monaco theme when the
  // user explicitly switches between dark / light / system in the settings.
  const themeSetting = projectedSettings.theme;
  // Host label (`user@host:port`) that names the host in the sudo prompt and keys
  // the (optional) credential-store entry. Sourced from the owning terminal tab's
  // connection config, reconnect-stable and byte-identical to the label the legacy
  // SFTP path used, so sudo passwords saved before the sftp→session convergence
  // (#2422) still resolve (#2424 / #2426). Null for local tabs and non-labelable
  // session backends (Docker / FTP / agent) — the sudo prompt / credential
  // namespacing then falls back to the file path.
  const hostLabel = useAppStore((s) => deriveEditorHostLabel(s, meta));
  // Live credential-store status — the "save in credential store" option only
  // appears when it is unlocked.
  const credentialStoreUnlocked = useAppStore(
    (s) => s.credentialStoreStatus?.status === "unlocked"
  );
  // The live state of the session behind a remote tab (#7097): the toolbar says
  // when it reconnects or is gone, and Save waits for it instead of failing.
  const { link, reconnect: reconnectLink, startNewShell } = useRemoteEditorLink(meta);
  const remoteLinkDown = meta.isRemote && link !== "up";
  const linkHost = hostFromLabel(hostLabel);
  // "on disk" for a local file, "on <host>" for a remote one (#8663).
  const location = fileLocation(meta.isRemote, linkHost);

  const [content, setContent] = useState<string | null>(null);
  const [savedContent, setSavedContent] = useState<string | null>(null);
  // The unsaved text of another editor of this tab that is still mounted while
  // this one first renders (#9227): the editor this one replaces when the tab
  // is split, moved to another panel or tab group, or the in-panel editor when
  // this one is the zoom overlay. Read once, during the first render, before
  // React unmounts the editor being replaced; the load uses it instead of the
  // disk text, like a buffer carried in from another window.
  const [adoptedBuffer] = useState(() => {
    const live = readEditorBuffer(tabId);
    return live?.dirty ? live.content : null;
  });
  const adoptedBufferRef = useRef(adoptedBuffer);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // What the shared probe found in the file's bytes (#8661): a binary file
  // shows the binary pane; text keeps its encoding, BOM and line endings so a
  // save writes back exactly what it read. `textFile` is null for a scratch buffer.
  const [binaryFile, setBinaryFile] = useState(false);
  const [textFile, setTextFile] = useState<Omit<TextFile, "text"> | null>(null);
  const [eolNoteDismissed, setEolNoteDismissed] = useState(false);
  // Live mirror for the stable callbacks: the BOM every write puts back (#8661).
  const bomRef = useRef(false);
  bomRef.current = textFile?.bom ?? false;
  // Text that is not UTF-8 opens read-only: saving it would rewrite its bytes.
  const encodingReadonly = textFile !== null && !textFile.editable;

  // Large-file guard. When the file exceeds
  // LARGE_FILE_THRESHOLD_BYTES its contents are NOT loaded automatically; this
  // holds the stat'd size so the guard screen can warn the user, who may open it
  // anyway. Null for under-threshold files or once the user has confirmed
  // (confirmation itself is tracked in a ref so the load effect can read it
  // without re-arming the guard).
  const [pendingLargeFile, setPendingLargeFile] = useState<{ size: number } | null>(null);
  // Set when an external on-disk change grew the open file past the threshold:
  // the automatic reload is skipped (re-reading it would re-freeze the app) and
  // a banner offers a manual reload instead. Holds the new on-disk size.
  const [largeReloadSize, setLargeReloadSize] = useState<number | null>(null);
  // The size the open file grew to past the threshold outside the editor, kept
  // until the buffer reflects the file again (reloaded or saved) or the user
  // chose Keep my changes (#10111). While set, the buffer is behind the file:
  // any unsaved edit is a conflict, the same as any external change, so Reload
  // never drops the edits silently and Save asks before overwriting.
  const [diskGrownSize, setDiskGrownSize] = useState<number | null>(null);
  // Bumped to re-run the file-load effect after the user chooses "Open anyway",
  // without changing the file identity that gates the guard.
  const [loadNonce, setLoadNonce] = useState(0);
  // Cancels the read in flight (#8665): the loading pane's Cancel drops its
  // result and shows the open as failed, with Retry. Null when no read runs.
  const cancelLoadRef = useRef<(() => void) | null>(null);
  // "Reconnect and retry" on a load error for a lost link (#8314): reconnect
  // the session, then read the file again once the link is back up.
  const retryLoadOnLinkUpRef = useRef(false);
  const handleReconnectAndRetry = useCallback(() => {
    if (!reconnectLink) return;
    retryLoadOnLinkUpRef.current = true;
    reconnectLink();
  }, [reconnectLink]);
  // "Reconnect and save" on the link banner while a save is pending (#8391,
  // #10112), or "Reconnect and retry" on a save error whose link is back up:
  // the same reconnect, then the buffer is saved again once the link is back
  // up. The buffer is never touched; a reconnect that gives up leaves the
  // banner up. A save tried while the link reconnects queues here too.
  const retrySaveOnLinkUpRef = useRef(false);
  const handleReconnectAndSave = useCallback(() => {
    if (!reconnectLink) return;
    retrySaveOnLinkUpRef.current = true;
    reconnectLink();
  }, [reconnectLink]);
  useEffect(() => {
    if (link !== "up") return;
    if (retryLoadOnLinkUpRef.current) {
      retryLoadOnLinkUpRef.current = false;
      setLoadNonce((n) => n + 1);
    }
    // A save that failed on the lost link is stale once it is back (#10112):
    // it either runs again below or waits for the user's next Save.
    setSaveError((prev) => (prev?.verb === "save" && prev.connectionLost ? null : prev));
    if (retrySaveOnLinkUpRef.current) {
      retrySaveOnLinkUpRef.current = false;
      // saveRef holds this render's handleSave, which sees the link as up.
      saveRef.current();
    }
  }, [link]);
  const [saving, setSaving] = useState(false);
  // Surfaced when a save fails (e.g. permission denied on a remote file). Unlike
  // `error` — which replaces the whole editor for a load failure — this is a
  // dismissible banner shown above the editor so the buffer (and its unsaved
  // changes) stay intact and the user can retry. (#969)
  // Held as "Couldn't <verb> <file>" plus its plain reason (#7097).
  const [saveError, setSaveError] = useState<EditorFailure | null>(null);
  // Monaco theme derived from the active termiHub theme's colorScheme.
  // getCurrentTheme() always returns the resolved theme (built-in, Solarized,
  // custom, or plugin — "system" resolves to dark or light), so every light
  // theme gets the light editor.
  const [monacoTheme, setMonacoTheme] = useState(() => getMonacoTheme(getCurrentTheme()));

  // Path a scratch buffer was saved to via Save As. Once set, the scratch tab
  // behaves like a normal on-disk editor (subsequent saves write here directly).
  const [scratchSavedPath, setScratchSavedPath] = useState<string | null>(null);

  // Whether the remote (SFTP) connection can also open an exec channel — i.e.
  // it is a full SSH+shell connection, not an SFTP-only / relayed one. Gates
  // future privilege-elevated ("save with sudo") writes, which need a shell to
  // run `sudo`. `false` for local files and SFTP-only connections.
  const [execCapable, setExecCapable] = useState(false);

  // Whether a session-layer-backed remote tab's backend is SFTP-backed and can
  // therefore drive the SFTP-advanced ops (#2420). Determined by the exec-
  // capability probe: `session_has_exec_capability` resolves only for an
  // SFTP-backed session and errors for a byte-based backend (Docker / FTP /
  // remote-agent), so a resolved probe flips this on. Always `false` for local
  // tabs and for byte-based session backends.
  const [sessionSftpCapable, setSessionSftpCapable] = useState(false);

  // Authoritative writability of the remote file, from a non-destructive SFTP
  // write-open probe (#1324/#1325): `false` = read-only (server denied the
  // write-open), `true` = writable, `"unknown"` = probe inconclusive. Only
  // `false` surfaces the read-only badge/banner; `true`/`"unknown"` leave the
  // direct-save path untouched. Local files stay `"unknown"` (never probed).
  const [writable, setWritable] = useState<boolean | "unknown">("unknown");
  // Whether the user has dismissed the read-only notice banner. The badge is a
  // persistent state indicator; only the banner is dismissible.
  const [readonlyBannerDismissed, setReadonlyBannerDismissed] = useState(false);
  // Whether the user has dismissed the FTP editing-limits note.
  const [ftpNoteDismissed, setFtpNoteDismissed] = useState(false);

  // Set when the file changed on disk while the buffer had unsaved edits (#1620).
  // This is the genuine-conflict case: we detect it and surface a non-destructive
  // notice, but deliberately do NOT auto-reload (which would clobber the user's
  // edits) — the resolution policy is a deferred decision. The clean case (no
  // unsaved edits) reloads silently instead and never sets this.
  const [diskChangedWhileDirty, setDiskChangedWhileDirty] = useState(false);
  // The open file was deleted or moved outside the editor (#8663): the watcher
  // or the poll found it gone. A Save then asks before re-creating it.
  const [fileGone, setFileGone] = useState(false);
  const fileGoneRef = useRef(false);
  fileGoneRef.current = fileGone;
  // The question a Save stopped to ask (#8663), and a "Save and close" that
  // waits for its answer.
  const [saveGuard, setSaveGuard] = useState<SaveGuardKind | null>(null);
  const pendingGuardCloseRef = useRef<{ tabId: string; panelId: string } | null>(null);
  // The other version shown by Compare (#8663); null while Compare is closed.
  const [compareTheirs, setCompareTheirs] = useState<string | null>(null);
  // What Retry runs again when the save-error banner shows a failed reload.
  const reloadRetryRef = useRef<ReloadRetry | null>(null);

  // Elevated ("sudo") edit mode. Once a save is authorized with sudo, the tab
  // stays in elevated mode for the rest of the session: a persistent `sudo`
  // marker is shown and subsequent saves route through the elevated path.
  const [elevated, setElevated] = useState(false);
  // Sudo prompt dialog state. `sudoAttempt` is 1-based; a rejected password
  // bumps it (up to MAX_SUDO_ATTEMPTS) while the dialog stays open. `sudoBusy`
  // drives the dialog's pending state while the backend verifies.
  const [sudoDialogOpen, setSudoDialogOpen] = useState(false);
  const [sudoAttempt, setSudoAttempt] = useState(1);
  const [sudoBusy, setSudoBusy] = useState(false);
  // The attempt counter and the in-flight guard as refs (#8651): a second
  // submit that arrives before React re-renders must neither start a second
  // sudo try nor read a stale attempt number, so the count never skips.
  const sudoAttemptRef = useRef(1);
  const sudoInFlightRef = useRef(false);
  const setSudoAttemptBoth = useCallback((n: number) => {
    sudoAttemptRef.current = n;
    setSudoAttempt(n);
  }, []);

  // SFTP-only read-only fallback (#1330). When the file is read-only and the
  // connection has no exec channel, sudo elevation is impossible; the user may
  // instead save a copy of the buffer to a writable remote path (this dialog)
  // or to this computer.
  const [saveCopyDialogOpen, setSaveCopyDialogOpen] = useState(false);
  const [saveCopyBusy, setSaveCopyBusy] = useState(false);
  // The remote copy path that already exists and awaits Replace / Cancel (#8662).
  const [saveCopyReplacePath, setSaveCopyReplacePath] = useState<string | null>(null);
  // One copy write at a time, whatever starts it (#8651).
  const saveCopyInFlightRef = useRef(false);
  // Connecting user's resolved remote home directory, used to pre-fill the
  // "Save a copy…" dialog with a likely-writable destination (#1535). Null
  // until resolved (or if resolution fails / the file is local).
  const [remoteHome, setRemoteHome] = useState<string | null>(null);

  const saveRef = useRef<() => void>(() => {});
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const commandTargetRef = useRef<EditorCommandTarget | null>(null);
  const unregisterCommandsRef = useRef<(() => void) | null>(null);
  // Once the user chooses "Open anyway" for an over-threshold file, the guard is
  // bypassed for that file identity (re-armed when the tab points at a different
  // file). A ref, not state, so the load effect can consult it without depending
  // on it — the confirm handler bumps `loadNonce` to re-run the load.
  const largeFileConfirmedRef = useRef(false);
  const loadIdentityRef = useRef("");
  // Path+transport of the file whose content currently lives in the buffer, and
  // the buffer's live dirty state — both read by the load effect to guard
  // against clobbering unsaved edits when it re-runs for an identity churn.
  // Refs (not effect deps) so the guard sees the current values
  // without re-running the load on every keystroke.
  const loadedFileKeyRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  // In-memory session password cache ("Remember for this session"). Held in a
  // ref — never React/store state and never {@link EditorTabMeta} — so it is
  // impossible for it to be serialized into persisted tab/workspace state.
  const sudoPasswordRef = useRef<string | null>(null);
  // A close request that must fire only once a deferred elevated (sudo) write
  // actually succeeds. "Save and close" on the sudo path opens the
  // password dialog and returns before the write happens, so the close cannot
  // run synchronously without discarding the buffer. It is stashed here and
  // fired from the sudo completion handler on success; cancelling or failing the
  // prompt clears it and leaves the tab open.
  const pendingSudoCloseRef = useRef<{ tabId: string; panelId: string } | null>(null);
  // A bulk close dialog's save that waits for the answer to the save question
  // or the sudo prompt (#9254): resolved with what the answer came to, so the
  // dialog's row shows it without a second Save.
  const guardAnswerRef = useRef<((result: EditorSaveResult) => void) | null>(null);
  const sudoAnswerRef = useRef<((result: EditorSaveResult) => void) | null>(null);

  // A scratch buffer has no on-disk counterpart until the user saves it.
  const isUnsavedScratch = meta.scratch === true && scratchSavedPath === null;
  // The unsaved text this editor shows instead of the loaded text, taken once:
  // a buffer carried in from another window (#4412) or stashed by this tab's
  // editor that unmounted for a re-mount (#9227), else the adopted text of
  // another editor of this tab that is still mounted.
  const takeUnsavedBuffer = (): string | null => {
    const carried = takeCarriedBuffer(tabId);
    const adopted = adoptedBufferRef.current;
    adoptedBufferRef.current = null;
    return carried ?? adopted;
  };
  // The effective path used for display, language detection and saving.
  const effectivePath = scratchSavedPath ?? meta.filePath;
  // Stable, per-editor-instance key for the local file watch (#1620). Keyed off
  // React's useId rather than the tab id so a second instance for the same tab
  // (e.g. the zoom overlay) gets its own watch and its own cleanup,
  // and never tears down the other instance's watcher.
  const watchId = useId();
  // A monotonic per-effect-run counter. Combined with the stable `watchId` it
  // gives every watch registration a unique id, so a slow-to-register watch
  // from a superseded run only ever unwatches *its own* registration and never
  // the current run's watch that reuses the base id.
  const watchRunRef = useRef(0);
  const fileName = getBasename(effectivePath);
  const detectedLanguage = resolveLanguage(fileName, fileLanguageMappings);
  // The file facts the status bar shows (#8661, #8667), mirrored into a ref for
  // the stable Monaco callbacks. Mixed line endings last until the buffer is
  // edited or converted: Monaco normalises its model at once, but the buffer
  // text keeps the file's bytes until the first change.
  const mixedEol = useMemo(
    () => textFile?.lineEndings === "mixed" && detectLineEndings(content ?? "") === "mixed",
    [textFile?.lineEndings, content]
  );
  const fileStatus: EditorFileStatus = {
    encoding: textFile?.encoding ?? "UTF-8",
    encodingEditable: !encodingReadonly,
    mixedEol,
    fileName: meta.scratch ? undefined : fileName,
  };
  const fileStatusRef = useRef(fileStatus);
  fileStatusRef.current = fileStatus;
  const encodingReadonlyRef = useRef(encodingReadonly);
  encodingReadonlyRef.current = encodingReadonly;
  // One Monaco model per tab, never per file name: two tabs for `config.yml` on
  // two hosts must not share a buffer (#9225). The zoom overlay of this tab
  // shares it on purpose.
  const monacoPath = editorModelPath(tabId, fileName, meta.scratch === true);

  // "Couldn't <verb> <file>" with its plain reason, naming the connection when
  // the link is gone (#7097, `docs/copy-style.md`, "Error toasts").
  const failureFor = useCallback(
    (verb: string, err: unknown): EditorFailure =>
      describeEditorFailure(verb, fileName, err, {
        remote: meta.isRemote,
        link,
        host: linkHost,
      }),
    [fileName, meta.isRemote, link, linkHost]
  );

  // Last-seen remote stat (mtime + size) of the file as loaded or last saved
  // (#1627, #7097). The external-change poll compares against it, and so does
  // every save before it writes. Keyed to the file identity: the reconnect-stable
  // `sessionKey` (a reconnect swaps the session id, not the file) plus the path,
  // so it survives visibility toggles and reconnects but resets for another file.
  const remoteBaselineKey =
    meta.isRemote && meta.sessionBrowser && !meta.scratch
      ? `${meta.sessionKey ?? meta.sessionBrowser.sessionId}|${effectivePath}`
      : "";
  const remoteBaselineRef = useRef<{ key: string; value: RemoteStat | null }>({
    key: "",
    value: null,
  });

  // One remote stat of the open file, or null when it fails (logged only).
  const statRemote = useCallback(async (): Promise<RemoteStat | null> => {
    if (!meta.isRemote || !meta.sessionBrowser) return null;
    try {
      const entry = await sessionStat(meta.sessionBrowser.sessionId, effectivePath);
      return { modified: entry.modified, size: entry.size };
    } catch (err) {
      frontendLog("file_editor", `remote stat failed for tab ${tabId}: ${errorMessage(err)}`);
      return null;
    }
  }, [meta.isRemote, meta.sessionBrowser, effectivePath, tabId]);

  // Record what the server holds now as the baseline, after a save or a reload.
  const recordRemoteBaseline = useCallback(async (): Promise<void> => {
    const key = remoteBaselineKey;
    if (!key) return;
    const current = await statRemote();
    if (current) remoteBaselineRef.current = { key, value: current };
  }, [remoteBaselineKey, statRemote]);

  // The SFTP-advanced ops for this tab, bound to its remote transport, or null
  // when none apply (#2420). The session path is offered these ops only once the
  // capability probe has confirmed the backend is SFTP-backed (`sessionSftpCapable`)
  // — a byte-based backend (Docker / FTP / remote-agent) keeps plain read/write
  // only and this stays null, as do local tabs and scratch buffers. See
  // {@link RemoteAdvancedOps}.
  const advancedOps = useMemo<RemoteAdvancedOps | null>(() => {
    if (!meta.isRemote || meta.scratch) return null;
    const sessionId = meta.sessionBrowser?.sessionId;
    if (sessionId && sessionSftpCapable) {
      return {
        checkWritable: (path) => sessionCheckWritable(sessionId, path),
        realpath: (path) => sessionRealpath(sessionId, path),
        // Every write puts the file's BOM back (#8661).
        writeElevated: (path, fileContent, password) =>
          sessionWriteFileElevated(
            sessionId,
            path,
            textForDisk(fileContent, bomRef.current),
            password
          ),
        writeContent: (path, fileContent, overwrite) =>
          sessionWriteFile(
            sessionId,
            path,
            new TextEncoder().encode(textForDisk(fileContent, bomRef.current)),
            overwrite
          ),
      };
    }
    return null;
  }, [meta.isRemote, meta.scratch, meta.sessionBrowser, sessionSftpCapable]);

  // Re-derive Monaco theme when the settings theme changes.
  useEffect(() => {
    setMonacoTheme(getMonacoTheme(getCurrentTheme()));
  }, [themeSetting]);

  // Also update when the OS theme changes while in "system" mode.
  useEffect(() => {
    return onThemeChange(() => {
      setMonacoTheme(getMonacoTheme(getCurrentTheme()));
    });
  }, []);

  // Metadata-only size probe for the tab's transport,
  // shared by the initial-load and external-change large-file guards. A `stat`
  // is a single cheap round-trip. Returns null on any failure so a probe we
  // couldn't complete never blocks opening or reloading the file — the read then
  // proceeds exactly as before the guard existed.
  const probeEffectiveSize = useCallback(async (): Promise<number | null> => {
    try {
      const entry =
        meta.isRemote && meta.sessionBrowser
          ? await sessionStat(meta.sessionBrowser.sessionId, effectivePath)
          : await localStat(effectivePath);
      return typeof entry?.size === "number" ? entry.size : null;
    } catch (err) {
      frontendLog(
        "file_editor",
        `size probe failed for ${effectivePath}; large-file guard skipped: ${errorMessage(err)}`
      );
      return null;
    }
  }, [meta.isRemote, meta.sessionBrowser, effectivePath]);

  // Stable primitive session identity for the load effect. Keying the
  // effect on this string rather than the `meta.sessionBrowser` OBJECT means a
  // mere identity-object churn for the same session (e.g. the projection /
  // agent-reconnect lifecycle handing back a fresh `sessionBrowser` ref for the
  // same file) does NOT re-trigger a disk reload that would clobber the buffer.
  const sessionIdentity = meta.sessionBrowser?.sessionId;

  // Load file content on mount
  useEffect(() => {
    let cancelled = false;

    // Scratch buffers are seeded from in-memory content and never read from
    // disk. Content equals savedContent so it is not "modified", but the buffer
    // is still flagged unsaved (see the dirty-tracking effect below) so closing
    // it warns the user.
    if (meta.scratch) {
      const seeded = meta.scratchContent ?? "";
      setContent(takeUnsavedBuffer() ?? seeded);
      setSavedContent(seeded);
      setLoading(false);
      return;
    }

    // Dirty guard: if the buffer already holds THIS file and has
    // unsaved edits, do not re-read from disk over the top of them. The effect
    // re-ran for the same file (e.g. the `sessionBrowser` identity churned on an
    // agent-reconnect / projection cycle), and silently loading disk content
    // here would destroy the user's in-progress work. Preserve the buffer
    // instead; the existing conflict/reload affordances still let the user pull
    // disk content deliberately. A genuinely different file has a different
    // `fileKey` and still loads normally below.
    const fileKey = `${meta.isRemote ? 1 : 0}|${meta.filePath}`;
    if (loadedFileKeyRef.current === fileKey && dirtyRef.current) {
      frontendLog(
        "file_editor",
        `skipped reload for ${meta.filePath}: buffer has unsaved edits (identity churn)`
      );
      return;
    }

    setLoading(true);
    setError(null);
    setBinaryFile(false);
    setPendingLargeFile(null);
    setLargeReloadSize(null);
    setDiskGrownSize(null);
    cancelLoadRef.current = () => {
      cancelled = true;
      cancelLoadRef.current = null;
      setError(LOAD_CANCELLED_REASON);
      setLoading(false);
    };

    // Re-arm the large-file guard whenever the tab points at a different file; a
    // bare `loadNonce` bump (the user's "Open anyway") keeps the same identity so
    // the confirmation is preserved and the load proceeds.
    const identity = `${fileKey}|${meta.sessionBrowser?.sessionId ?? ""}`;
    if (loadIdentityRef.current !== identity) {
      loadIdentityRef.current = identity;
      largeFileConfirmedRef.current = false;
    }

    const loadContent = async () => {
      try {
        // Large-file guard: stat before reading so a huge
        // file never silently loads. Above the threshold we warn and hand the
        // decision to the user instead of loading a multi-hundred-MB buffer into
        // Monaco (for remote files it also crosses IPC as a JSON number[]). A
        // failed probe falls through to the normal read — it must not regress
        // ordinary files.
        //
        // A remote file is always stat'd: the same stat, taken before the read,
        // is the baseline every later save compares against (#7097).
        const baselineKey = remoteBaselineKey;
        let loadStat: RemoteStat | null = null;
        let size: number | null = null;
        if (baselineKey) {
          loadStat = await statRemote();
          size = loadStat?.size ?? null;
        } else if (!largeFileConfirmedRef.current) {
          size = await probeEffectiveSize();
        }
        if (cancelled) return;
        if (!largeFileConfirmedRef.current && size !== null && size > LARGE_FILE_THRESHOLD_BYTES) {
          setPendingLargeFile({ size });
          setLoading(false);
          return;
        }
        const file = await readEditorFile(
          meta.isRemote ? (meta.sessionBrowser?.sessionId ?? null) : null,
          meta.filePath
        );
        if (!cancelled && file.kind === "binary") {
          // No text to show, so nothing to edit or save (#8661). A buffer
          // carried from another window still opens: it is the user's text.
          const carried = takeUnsavedBuffer();
          if (carried === null) {
            setBinaryFile(true);
            setLoading(false);
            loadedFileKeyRef.current = fileKey;
            return;
          }
          setContent(carried);
          setSavedContent("");
          setTextFile(null);
          setLoading(false);
          loadedFileKeyRef.current = fileKey;
          return;
        }
        if (!cancelled && file.kind === "text") {
          const { text, ...format } = file;
          setTextFile(format);
          setEolNoteDismissed(false);
          // A buffer carried over from another window (#4412) or kept across
          // a re-mount (#9227) replaces the disk text in the same render, so
          // the editor never shows (or reports) a clean buffer in between.
          setContent(takeUnsavedBuffer() ?? text);
          setSavedContent(text);
          setLoading(false);
          if (baselineKey && loadStat) {
            remoteBaselineRef.current = { key: baselineKey, value: loadStat };
          }
          // Record which file the buffer now holds so a later identity-churn
          // re-run can tell "same file, keep dirty edits" from "different file,
          // load it".
          loadedFileKeyRef.current = fileKey;
        }
      } catch (err) {
        if (cancelled) return;
        const carried = takeUnsavedBuffer();
        if (carried !== null) {
          // The moved buffer must not vanish behind a load error (#4412): keep
          // it editable and dirty, and say why the disk copy is missing.
          setContent(carried);
          setSavedContent("");
          setSaveError(failureFor("reload", err));
          setLoading(false);
          loadedFileKeyRef.current = fileKey;
          return;
        }
        setError(errorMessage(err));
        setLoading(false);
      }
    };

    void loadContent().finally(() => {
      if (!cancelled) cancelLoadRef.current = null;
    });
    return () => {
      cancelled = true;
      cancelLoadRef.current = null;
    };
    // Deps are the curated file-identity signals that must trigger a reload
    // (path / remote flag / session identity / scratch content / nonce). Other
    // `meta` fields and the setters are intentionally omitted so an unrelated
    // meta churn cannot re-load and blow away in-progress edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.filePath, meta.isRemote, sessionIdentity, meta.scratch, meta.scratchContent, loadNonce]);

  // "Open anyway" from the large-file guard: bypass the guard for this file and
  // re-run the load. The nonce bump keeps the file identity, so the confirmation
  // set here survives the re-run.
  const handleOpenLargeFile = useCallback(() => {
    largeFileConfirmedRef.current = true;
    setPendingLargeFile(null);
    setLoading(true);
    setLoadNonce((n) => n + 1);
  }, []);

  // Probe whether a session-layer tab's backend is SFTP-backed and whether it can
  // run remote commands (#2420). Determines whether privilege-elevated writes will
  // be offered. The probe doubles as the SFTP-capability signal:
  // `session_has_exec_capability` resolves (with the exec boolean) only for an
  // SFTP-backed session and rejects for a byte-based backend, so a resolve flips
  // `sessionSftpCapable` on (unlocking the advanced affordances) and a reject
  // leaves the tab on the byte-based read/write path with no advanced ops.
  useEffect(() => {
    let cancelled = false;
    setExecCapable(false);
    setSessionSftpCapable(false);
    if (!meta.isRemote || meta.scratch) return;

    const sessionId = meta.sessionBrowser?.sessionId;
    if (!sessionId) return;
    sessionHasExecCapability(sessionId)
      .then((capable) => {
        if (cancelled) return;
        // Resolved → the session is SFTP-backed; the boolean is its exec capability.
        setSessionSftpCapable(true);
        setExecCapable(capable);
        frontendLog(
          "file_editor",
          `session ${sessionId} is SFTP-backed; exec capability: ${capable}`
        );
      })
      .catch((err) => {
        if (cancelled) return;
        // Rejected → not SFTP-backed (byte-based backend); keep read/write only.
        setSessionSftpCapable(false);
        setExecCapable(false);
        frontendLog(
          "file_editor",
          `session ${sessionId} is not SFTP-backed; advanced editor ops disabled: ${errorMessage(
            err
          )}`
        );
      });
    return () => {
      cancelled = true;
    };
  }, [meta.isRemote, meta.scratch, meta.sessionBrowser]);

  // Resolve the connecting user's remote home directory so the "Save a copy…"
  // dialog can default to a likely-writable destination there (#1535). Uses the
  // tab's SFTP-advanced transport (sftp or session, #2420); passing "." to
  // realpath yields the session's home. Best-effort: a failure just leaves home
  // null and the dialog falls back to a same-directory sibling.
  useEffect(() => {
    let cancelled = false;
    if (!advancedOps) {
      setRemoteHome(null);
      return;
    }
    advancedOps
      .realpath(".")
      .then((home) => {
        if (cancelled) return;
        setRemoteHome(home);
        frontendLog("file_editor", `resolved remote home: ${home}`);
      })
      .catch((err) => {
        if (cancelled) return;
        setRemoteHome(null);
        frontendLog("file_editor", `remote home resolution failed: ${errorMessage(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [advancedOps]);

  // Probe the connecting user's actual write access to this remote file, in
  // parallel with the content read (it never blocks the load; a failure just
  // degrades to "unknown" so no badge is shown). Only a definitive read-only
  // result surfaces the badge/banner — detection only, no elevated save. (#1325)
  //
  // A byte-based session backend (FTP / Docker / remote-agent) has no write
  // probe, so its tab falls back to the listing's coarse `writable` hint from
  // `session_stat`: for FTP that is the MLSD `perm` fact (the login's
  // own rights) or the LIST mode bits. A local file asks `local_stat`, which
  // checks the user's own write access (#8664). `false` → read-only (Save
  // disabled); `true` / `null` / a failed stat → as before.
  useEffect(() => {
    let cancelled = false;
    setReadonlyBannerDismissed(false);
    if (!advancedOps) {
      setWritable("unknown");
      const sessionId = meta.isRemote && !meta.scratch ? meta.sessionBrowser?.sessionId : undefined;
      const local = !meta.isRemote && !meta.scratch;
      if (!sessionId && !local) return;
      const hintPath = meta.filePath;
      (sessionId ? sessionStat(sessionId, hintPath) : localStat(hintPath))
        .then((entry) => {
          if (cancelled) return;
          const hint = entry?.writable;
          setWritable(typeof hint === "boolean" ? hint : "unknown");
          frontendLog("file_editor", `writability hint for ${hintPath}: ${hint ?? "unknown"}`);
        })
        .catch((err) => {
          if (cancelled) return;
          frontendLog(
            "file_editor",
            `writability hint failed for ${hintPath}: ${errorMessage(err)}`
          );
        });
      return () => {
        cancelled = true;
      };
    }
    const filePath = meta.filePath;
    advancedOps
      .checkWritable(filePath)
      .then((result) => {
        if (cancelled) return;
        const mapped = result === "readOnly" ? false : result === "writable" ? true : "unknown";
        setWritable(mapped);
        frontendLog("file_editor", `writability for ${filePath}: ${result}`);
      })
      .catch((err) => {
        if (cancelled) return;
        setWritable("unknown");
        frontendLog(
          "file_editor",
          `writability probe failed for ${filePath}: ${errorMessage(err)}`
        );
      });
    return () => {
      cancelled = true;
    };
  }, [advancedOps, meta.filePath, meta.isRemote, meta.scratch, meta.sessionBrowser?.sessionId]);

  // An unsaved scratch buffer has no on-disk copy, so it is always considered
  // dirty (closing it would lose the captured content) until saved via Save As.
  const isDirty =
    content !== null && savedContent !== null && (isUnsavedScratch || content !== savedContent);
  // Mirror the live dirty state into a ref the load effect can read without
  // depending on it (dirty guard). Assigned every render so the effect,
  // which runs after commit, always sees the current value.
  dirtyRef.current = isDirty;

  // The way on for a read-only file (#8664), one rule for the toolbar button
  // and the banner: "sudo" swaps Save for "Save with sudo…" (a shell exists and
  // the session is not elevated yet); "elevated" keeps Save, which now routes
  // through sudo; "copy" (a local file, an SFTP-only host #1330, or a session
  // backend whose listing says read-only) disables Save and offers
  // "Save a copy…" instead of letting the write fail.
  // Text that is not UTF-8 (#8661) is read-only for every route, sudo
  // included, so its encoding banner alone explains it: the permission route
  // stays null rather than offering a sudo save that could not run.
  const readOnly = encodingReadonly
    ? null
    : readOnlyRoute({
        writable,
        advanced: !!advancedOps,
        execCapable,
        elevated,
      });
  // Whether a failed direct save can be retried with sudo (a shell exists).
  const canRetryWithSudo = !!advancedOps && execCapable && !elevated;
  // FTP editing limits note: whole-file re-upload, no atomic save,
  // no elevated save. Shown as a banner while writability is unknown; the
  // toolbar badge carries the same text as a tooltip otherwise.
  const isFtpTab = meta.isRemote && meta.sessionBrowser?.connectionType === "ftp";

  // Expose the live buffer so "Move tabs" on window close can carry it to the
  // destination window instead of discarding it (#4412). Read through a ref so
  // the provider always returns the current text without re-registering.
  const liveBufferRef = useRef({ content, savedContent, isDirty, isUnsavedScratch, effectivePath });
  liveBufferRef.current = { content, savedContent, isDirty, isUnsavedScratch, effectivePath };
  useEffect(() => {
    const unregister = registerEditorBuffer(
      tabId,
      () => {
        const live = liveBufferRef.current;
        if (live.content === null) return null;
        return {
          content: live.content,
          filePath: live.effectivePath,
          scratch: live.isUnsavedScratch,
          dirty: live.isDirty,
        };
      },
      // The zoom overlay closing hands its buffer back to this editor (#9227):
      // it may have saved, so take the saved text too.
      (handBack) => {
        setContent(handBack.content);
        setSavedContent(handBack.savedContent);
      }
    );
    // Unsaved edits outlive this editor while the tab stays open (#9227).
    // The Monaco model is kept on unmount (`keepCurrentModel`) and disposed
    // only here, once the tab is gone.
    return () => {
      unregister();
      const live = liveBufferRef.current;
      if (hasEditorBuffer(tabId)) {
        // Another editor of this tab stays mounted (the in-panel editor, when
        // this is the zoom overlay). The in-panel editor, while superseded,
        // is not the authoritative copy, so it hands nothing back.
        if (!supersededRef.current && live.content !== null) {
          handBackEditorBuffer(tabId, { content: live.content, savedContent: live.savedContent });
        }
        return;
      }
      if (!isTabInWindow(tabId)) {
        // Closed, or moved to another window: nothing in this window shows the
        // tab's model again.
        for (const model of monaco.editor.getModels?.() ?? []) {
          if (isEditorModelOfTab(model.uri.path, tabId)) model.dispose();
        }
        return;
      }
      // Re-mounted elsewhere in this window: the editor that mounts next for
      // the tab takes the text, the same way a window move carries it.
      if (live.isDirty && live.content !== null) stashCarriedBuffer(tabId, live.content);
    };
  }, [tabId]);

  // Sync dirty state to the store (drives the tab dirty dot and close prompt).
  // A superseded in-panel editor leaves it to the zoom overlay, and takes over
  // again once the overlay has handed its buffer back.
  useEffect(() => {
    if (content === null || savedContent === null || supersededByZoom) return;
    setEditorDirty(tabId, isDirty);
  }, [isDirty, content, savedContent, tabId, setEditorDirty, supersededByZoom]);

  // Once the buffer is clean again (saved, or edits reverted), a pending
  // disk-changed conflict notice no longer applies (#1620).
  useEffect(() => {
    if (!isDirty && diskChangedWhileDirty) setDiskChangedWhileDirty(false);
  }, [isDirty, diskChangedWhileDirty]);

  // A file that grew past the large-file threshold outside the editor was not
  // reloaded, so the buffer is behind it (#10111). An unsaved edit on top of
  // that is a conflict, the same as any external change: the shared banner
  // replaces the grow notice and a Save asks first. Back to a clean buffer,
  // the grow notice returns.
  useEffect(() => {
    if (diskGrownSize === null) return;
    if (isDirty && !diskChangedWhileDirty) {
      setDiskChangedWhileDirty(true);
      setLargeReloadSize(null);
    } else if (!isDirty && !diskChangedWhileDirty && content !== null) {
      setLargeReloadSize((prev) => prev ?? diskGrownSize);
    }
  }, [isDirty, diskChangedWhileDirty, diskGrownSize, content]);

  // Adopt `disk` as the new buffer-and-saved content. Monaco is uncontrolled,
  // so update its model directly (preserving cursor/scroll) when mounted;
  // otherwise updating state is enough and the load path renders from it.
  // Setting savedContent === the new content leaves the buffer clean
  // (content === savedContent). (#1620)
  //
  // The text is replaced as ONE undoable edit, not with `setValue` (which wipes
  // the undo stack): Undo after "Reload from disk" brings the discarded edits
  // back (#8663). That is safer than a confirm, which can be clicked through
  // and still lose them.
  const applyDiskContent = useCallback((disk: string) => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (editor && model) {
      const view = editor.saveViewState();
      setSavedContent(disk);
      // Match the file's line endings first, so the buffer equals `disk`.
      const eol = disk.includes("\r\n") ? "\r\n" : disk.includes("\n") ? "\n" : null;
      if (eol && model.getEOL() !== eol) {
        model.pushEOL(
          eol === "\r\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF
        );
      }
      // Fires onChange -> setContent(disk); the buffer stays clean.
      editor.pushUndoStop();
      editor.executeEdits("termihub-reload", [
        { range: model.getFullModelRange(), text: disk, forceMoveMarkers: true },
      ]);
      editor.pushUndoStop();
      if (view) editor.restoreViewState(view);
    } else {
      setContent(disk);
      setSavedContent(disk);
    }
  }, []);

  // Read the current on-disk contents of the open file via whichever transport
  // backs the tab (local / SFTP / session layer). Used by both the external-
  // change reload paths and the "Reload from disk" button so local (#1620) and
  // remote (#1627) files share one read path.
  const readEffectiveFile = useCallback(async (): Promise<ProbedFile> => {
    const sessionId = meta.isRemote ? (meta.sessionBrowser?.sessionId ?? null) : null;
    return await readEditorFile(sessionId, effectivePath);
  }, [meta.isRemote, meta.sessionBrowser, effectivePath]);

  // Whether a failed read means the file is gone (#8663). A local read fails
  // with a plain I/O error, so a stat confirms it with the typed `not_found`.
  const confirmGone = useCallback(
    async (err: unknown): Promise<boolean> => {
      if (isFileGoneFailure(err)) return true;
      try {
        if (meta.isRemote && meta.sessionBrowser) {
          await sessionStat(meta.sessionBrowser.sessionId, effectivePath);
        } else {
          await localStat(effectivePath);
        }
        return false;
      } catch (statErr) {
        return isFileGoneFailure(statErr);
      }
    },
    [meta.isRemote, meta.sessionBrowser, effectivePath]
  );

  // A reload that could not read the file says so in place (#8663): the
  // save-error banner reads "Couldn't reload <file>" with a Retry.
  const showReloadFailure = useCallback(
    (verb: "reload" | "compare", err: unknown, retry: ReloadRetry) => {
      frontendLog("file_editor", `${verb} of tab ${tabId} failed: ${errorMessage(err)}`);
      reloadRetryRef.current = retry;
      setSaveError(failureFor(verb, err));
    },
    [failureFor, tabId]
  );
  const clearReloadFailure = useCallback(() => {
    reloadRetryRef.current = null;
    setSaveError((prev) => (prev && prev.verb !== "save" ? null : prev));
  }, []);

  // Adopt a re-read file (#8661): a file that turned binary shows the binary
  // pane; text takes its new encoding, BOM and line endings with its content.
  const applyDiskFile = useCallback(
    (file: ProbedFile) => {
      if (file.kind === "binary") {
        setBinaryFile(true);
        return;
      }
      const { text, ...format } = file;
      setTextFile(format);
      applyDiskContent(text);
    },
    [applyDiskContent]
  );

  // Reflect the current on-disk contents when the open file changed underneath
  // us — driven by the OS watcher for local files (#1620) and by the re-stat
  // poll for remote files (#1627). Both feed the same clean-reload / conflict
  // decision below.
  const reloadFromDisk = useCallback(async () => {
    // A scratch buffer that was never saved has no on-disk counterpart.
    if (isUnsavedScratch) return;

    // Large-file guard on the re-read path: a watched
    // file that grew past the threshold must not be re-read automatically — that
    // would re-freeze the app on every external change. Skip the auto-reload and
    // surface a banner offering a manual reload instead. A failed probe falls
    // through to the normal reload.
    if (!largeFileConfirmedRef.current) {
      const size = await probeEffectiveSize();
      if (size !== null && size > LARGE_FILE_THRESHOLD_BYTES) {
        frontendLog(
          "file_editor",
          `external change grew tab ${tabId} to ${size} bytes; skipping auto-reload (large-file guard)`
        );
        // The buffer is now behind the file. With unsaved edits that is the
        // shared conflict, with the size in its subheading; a clean buffer gets
        // the grow notice (#10111). The effect above keeps the two in step.
        setDiskGrownSize(size);
        if (content !== null && content !== savedContent) {
          setLargeReloadSize(null);
          setDiskChangedWhileDirty(true);
        } else {
          setLargeReloadSize(size);
        }
        return;
      }
    }

    let file: ProbedFile;
    try {
      file = await readEffectiveFile();
    } catch (err) {
      // Deleted or moved: say so, keep the text (#8663).
      if (await confirmGone(err)) {
        frontendLog("file_editor", `open file of tab ${tabId} was deleted or moved`);
        setFileGone(true);
        return;
      }
      // A lost link is already shown by the connection banner.
      if (failureFor("reload", err).connectionLost) {
        frontendLog("file_editor", `external-change reload of tab ${tabId} lost the link`);
        return;
      }
      showReloadFailure("reload", err, "auto");
      return;
    }
    setFileGone(false);
    clearReloadFailure();
    const disk = textOf(file);
    // Nothing new relative to what we last loaded/saved. This also silently
    // absorbs the watcher event fired by our own save (disk === savedContent
    // afterwards), so saving never triggers a spurious reload.
    if (disk === savedContent) return;

    const hasUnsavedEdits = content !== null && content !== savedContent;
    if (hasUnsavedEdits) {
      // Genuine conflict: the file changed on disk while the buffer has local
      // edits. Detection only — do NOT clobber either side. The user resolves
      // it from the banner (Reload from disk / Keep my changes, #1620); until
      // then edits are kept and disk is untouched. Re-surfaces on each new
      // external change (savedContent is left untouched by "Keep my changes").
      frontendLog(
        "file_editor",
        `external change detected for tab ${tabId} with unsaved edits — surfacing conflict banner`
      );
      setDiskChangedWhileDirty(true);
      return;
    }

    // Happy path: the buffer is clean, so reflect the new content silently.
    applyDiskFile(file);
    frontendLog("file_editor", `reloaded tab ${tabId} from external on-disk change`);
  }, [
    isUnsavedScratch,
    probeEffectiveSize,
    readEffectiveFile,
    savedContent,
    content,
    tabId,
    applyDiskFile,
    confirmGone,
    failureFor,
    showReloadFailure,
    clearReloadFailure,
  ]);

  // "Reload anyway" from the grew-too-large banner: the user explicitly accepts
  // the cost, so bypass the guard (for this file) and load the on-disk contents.
  //
  // It never replaces unsaved edits (#10111): edits made while the notice was
  // up turn it into the shared conflict, where Reload from disk is undoable.
  const handleReloadLargeFile = useCallback(async () => {
    setLargeReloadSize(null);
    if (content !== null && content !== savedContent) {
      setDiskChangedWhileDirty(true);
      return;
    }
    largeFileConfirmedRef.current = true;
    let file: ProbedFile;
    try {
      file = await readEffectiveFile();
    } catch (err) {
      showReloadFailure("reload", err, "large");
      return;
    }
    clearReloadFailure();
    setDiskGrownSize(null);
    applyDiskFile(file);
    frontendLog("file_editor", `reloaded oversized tab ${tabId} from disk on user request`);
  }, [
    content,
    savedContent,
    readEffectiveFile,
    applyDiskFile,
    tabId,
    showReloadFailure,
    clearReloadFailure,
  ]);

  // Banner action "Reload from disk" (#1620, #1627): discard the unsaved buffer
  // edits and load the on-disk version (local or remote). Reuses the clean-case
  // read path; the only difference is it proceeds despite a dirty buffer. Once
  // applied, the buffer matches disk (clean), which also clears the conflict
  // banner.
  const handleReloadFromDisk = useCallback(async () => {
    if (isUnsavedScratch) return;
    setCompareTheirs(null);
    // A file that grew past the threshold: the banner said reloading may
    // freeze the editor, so this is the user's "load it anyway" (#10111).
    if (diskGrownSize !== null) largeFileConfirmedRef.current = true;
    let file: ProbedFile;
    try {
      file = await readEffectiveFile();
    } catch (err) {
      if (await confirmGone(err)) {
        setFileGone(true);
        return;
      }
      showReloadFailure("reload", err, "discard");
      return;
    }
    clearReloadFailure();
    setFileGone(false);
    setDiskGrownSize(null);
    setLargeReloadSize(null);
    applyDiskFile(file);
    setDiskChangedWhileDirty(false);
    void recordRemoteBaseline();
    frontendLog("file_editor", `reloaded tab ${tabId} from disk, discarding unsaved edits`);
  }, [
    isUnsavedScratch,
    diskGrownSize,
    readEffectiveFile,
    tabId,
    applyDiskFile,
    recordRemoteBaseline,
    confirmGone,
    showReloadFailure,
    clearReloadFailure,
  ]);

  // Compare (#8663): read the other version fresh and show it against the
  // buffer in Monaco's diff editor. A file that turned binary (#8661) has no
  // text to compare, so it shows as empty.
  const handleCompare = useCallback(async () => {
    try {
      const disk = textOf(await readEffectiveFile());
      clearReloadFailure();
      setCompareTheirs(disk ?? "");
    } catch (err) {
      showReloadFailure("compare", err, "compare");
    }
  }, [readEffectiveFile, showReloadFailure, clearReloadFailure]);

  // Banner action "Keep my changes" (#1620): dismiss the conflict banner and
  // ignore the on-disk change. Clears the pending-conflict state so a later
  // save is not blocked, but deliberately does NOT touch savedContent — the
  // buffer stays dirty (the user still has unsaved edits) and a subsequent
  // save overwrites disk with their version, which is the existing behaviour.
  // If the file changes on disk again, the watcher re-surfaces the banner.
  const handleKeepMyChanges = useCallback(() => {
    setDiskChangedWhileDirty(false);
    setDiskGrownSize(null);
    setCompareTheirs(null);
    frontendLog("file_editor", `kept unsaved edits for tab ${tabId}, ignoring on-disk change`);
  }, [tabId]);

  // Keep a stable ref so the (path-scoped) watch effect's event handler always
  // calls the latest reload logic without re-subscribing on every keystroke.
  const reloadFromDiskRef = useRef(reloadFromDisk);
  reloadFromDiskRef.current = reloadFromDisk;

  // Coalesce a burst of local-watch change events into a single reload through
  // the shared debounced-callback hook, matching the prior 150ms
  // hand-rolled debounce. Stable identity + latest-callback via the ref, and the
  // pending reload is dropped on unmount / when the watch effect re-runs.
  const debouncedReloadFromDisk = useDebouncedCallback(() => {
    void reloadFromDiskRef.current();
  }, 150);

  // Watch the open local file for external on-disk changes and reflect them
  // (#1620). Remote (SFTP / session) files use their own transports and are not
  // watched here; an unsaved scratch buffer has no on-disk file yet.
  useEffect(() => {
    // Superseded (zoomed) instances stay dormant: the zoom-overlay copy runs the
    // watch, so a second one here would double-watch the same file.
    if (meta.isRemote || isUnsavedScratch || supersededByZoom) return;
    const filePath = effectivePath;
    const runWatchId = `${watchId}:${watchRunRef.current++}`;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    let registered = false;
    let watchClosed = false;

    // Idempotently tear down the OS watch — but only once it has actually
    // registered. Calling `unwatchLocalFile` before the matching
    // `watchLocalFile` resolves would race ahead of it and leak the OS watcher.
    // `closeWatch` is a no-op until registration completes; the
    // start path calls it once registration lands if teardown got there first.
    const closeWatch = () => {
      if (watchClosed || !registered) return;
      watchClosed = true;
      // Best-effort teardown: the editor is gone, a leaked watch is only logged.
      fireAndForget(unwatchLocalFile(runWatchId), `unwatch local file ${runWatchId}`);
    };

    const start = async () => {
      try {
        await watchLocalFile(runWatchId, filePath);
        registered = true;
      } catch (err) {
        frontendLog(
          "file_editor",
          `failed to start local file watch for tab ${tabId}: ${errorMessage(err)}`
        );
        return;
      }
      // Torn down while the watch was registering: cleanup could not unwatch a
      // watch that did not exist yet, so unwatch it now that it does.
      if (disposed) {
        closeWatch();
        return;
      }
      const off = await onLocalFileChanged((changedWatchId) => {
        if (changedWatchId !== runWatchId) return;
        // Coalesce bursts on the frontend too — belt-and-braces over the
        // backend debounce.
        debouncedReloadFromDisk();
      });
      // The effect may have been torn down while awaiting the listener; drop it
      // and tear the (now-registered) watch down.
      if (disposed) {
        off();
        closeWatch();
      } else {
        unlisten = off;
      }
    };
    void start();

    return () => {
      disposed = true;
      debouncedReloadFromDisk.cancel();
      unlisten?.();
      closeWatch();
    };
  }, [
    meta.isRemote,
    isUnsavedScratch,
    effectivePath,
    watchId,
    tabId,
    supersededByZoom,
    debouncedReloadFromDisk,
  ]);

  // Poll a remote (SFTP / session) file for external on-disk changes (#1627).
  // Remote transports can't OS-watch, so we re-`stat` the open file on an
  // interval and compare mtime/size to the last-seen baseline; a change routes
  // through the same reload/conflict path (#1620) the local watcher uses. Kept
  // lightweight: only the focused, *visible* tab polls, it pauses while the
  // window is not focused, and a stat is a single metadata round-trip. A
  // detected change re-reads the full file (via `reloadFromDisk`) only then.
  useEffect(() => {
    if (!meta.isRemote || isUnsavedScratch || !isVisible || supersededByZoom) return;
    const sessionId = meta.sessionBrowser?.sessionId;
    if (!sessionId) return;
    const filePath = effectivePath;

    // Reset the baseline when the tab now points at a different remote file;
    // preserve it across visibility toggles and reconnects (same identity) so a
    // change that landed meanwhile is caught on the next visible poll.
    const identityKey = remoteBaselineKey;
    if (!identityKey) return;
    if (remoteBaselineRef.current.key !== identityKey) {
      remoteBaselineRef.current = { key: identityKey, value: null };
    }

    let disposed = false;

    const statFile = async (): Promise<{ modified: string; size: number } | null> => {
      try {
        const entry = await sessionStat(sessionId, filePath);
        return { modified: entry.modified, size: entry.size };
      } catch (err) {
        frontendLog(
          "file_editor",
          `remote stat poll failed for tab ${tabId}: ${errorMessage(err)}`
        );
        // Deleted or moved on the server: say so (#8663).
        if (!disposed && isFileGoneFailure(err)) setFileGone(true);
        return null;
      }
    };

    const tick = async () => {
      if (disposed) return;
      // Pause while the window is not focused — no point polling a remote file
      // the user isn't looking at. (jsdom / older envs may lack hasFocus.)
      if (typeof document !== "undefined" && typeof document.hasFocus === "function") {
        if (!document.hasFocus()) return;
      }
      const current = await statFile();
      if (disposed || !current) return;
      // The file is back after it was gone: re-read it (#8663).
      if (fileGoneRef.current) {
        remoteBaselineRef.current = { key: identityKey, value: current };
        void reloadFromDiskRef.current();
        return;
      }
      const baseline = remoteBaselineRef.current.value;
      // Seed the baseline on the first successful stat; only later changes fire.
      if (baseline === null) {
        remoteBaselineRef.current = { key: identityKey, value: current };
        return;
      }
      if (current.modified !== baseline.modified || current.size !== baseline.size) {
        remoteBaselineRef.current = { key: identityKey, value: current };
        frontendLog(
          "file_editor",
          `remote external change detected for tab ${tabId} (mtime/size changed)`
        );
        void reloadFromDiskRef.current();
      }
    };

    // Seed immediately so the first real detection latency is one interval, then
    // poll, and re-check the moment the window regains focus.
    void tick();
    const interval = clock.setInterval(() => {
      void tick();
    }, REMOTE_POLL_INTERVAL_MS);
    const onFocus = () => {
      void tick();
    };
    window.addEventListener("focus", onFocus);

    return () => {
      disposed = true;
      clock.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [
    meta.isRemote,
    meta.sessionBrowser,
    isUnsavedScratch,
    isVisible,
    effectivePath,
    tabId,
    supersededByZoom,
    remoteBaselineKey,
  ]);

  // A file that failed to load (e.g. the connection dropped) shows the
  // error-only view, which doesn't render the UnsavedChangesDialog. If such a
  // tab were left marked dirty, TabBar would raise a close prompt that can never
  // be answered, leaving the tab stuck open. It has nothing to save, so clear
  // its dirty flag and resolve any already-pending close request by closing it
  // outright. (#971)
  useEffect(() => {
    if (!error) return;
    setEditorDirty(tabId, false);
    if (pendingCloseRequest?.tabId === tabId) {
      const req = pendingCloseRequest;
      setPendingCloseRequest(null);
      closeTab(req.tabId, req.panelId);
    }
  }, [error, tabId, pendingCloseRequest, setEditorDirty, setPendingCloseRequest, closeTab]);

  // Apply the effects of a successful elevated write: mark the buffer saved,
  // enter (persistent) elevated mode, optionally cache the password for the
  // session, and confirm with a success toast.
  const applyElevatedSuccess = useCallback(
    (bufferContent: string, password: string, remember: boolean) => {
      setSavedContent(bufferContent);
      setFileGone(false);
      setDiskChangedWhileDirty(false);
      setDiskGrownSize(null);
      setElevated(true);
      if (remember) sudoPasswordRef.current = password;
      void recordRemoteBaseline();
      frontendLog("file_editor", `elevated save succeeded for ${meta.filePath}`);
    },
    [meta.filePath, recordRemoteBaseline]
  );

  // Attempt a single elevated write with a candidate password. Returns a small
  // discriminated outcome so the two call sites (silent cache/credential path
  // and the interactive dialog) can react. Non-password failures are surfaced
  // in the #969 banner here; the password is never logged.
  const attemptElevatedWrite = useCallback(
    async (password: string, bufferContent: string): Promise<"success" | "wrong" | "error"> => {
      if (!advancedOps) return "error";
      frontendLog(
        "file_editor",
        `elevated save attempt for ${meta.filePath} on ${hostLabel ?? "unknown host"}`
      );
      let result: ElevatedWriteResult;
      try {
        result = await advancedOps.writeElevated(meta.filePath, bufferContent, password);
      } catch (err) {
        frontendLog(
          "file_editor",
          `elevated save threw for ${meta.filePath}: ${errorMessage(err)}`
        );
        setSaveError(failureFor("save", err));
        return "error";
      }
      if (result.kind === "success") return "success";
      if (result.kind === "incorrectPassword") return "wrong";
      frontendLog("file_editor", `elevated save failed for ${meta.filePath}: ${result.message}`);
      setSaveError(failureFor("save", result.message));
      return "error";
    },
    [advancedOps, meta.filePath, hostLabel, failureFor]
  );

  // Save via the elevated (sudo) path, prompting only when needed. Tries the
  // in-memory session cache first, then an opt-in persisted credential (when the
  // store is unlocked); a hit saves silently, a miss or a stale/rejected
  // password opens the interactive prompt.
  const saveElevated = useCallback(async (): Promise<SaveOutcome> => {
    if (content === null || saving) return "failed";
    const bufferContent = content;
    setSaving(true);
    setSaveError(null);
    try {
      let password = sudoPasswordRef.current;
      let fromStore = false;
      if (!password && credentialStoreUnlocked && hostLabel) {
        try {
          password = await resolveCredential(hostLabel, "sudo_password");
          fromStore = password != null;
        } catch {
          password = null;
        }
      }
      if (password) {
        const outcome = await attemptElevatedWrite(password, bufferContent);
        if (outcome === "success") {
          applyElevatedSuccess(bufferContent, password, true);
          return "saved";
        }
        if (outcome === "error") return "failed";
        // Stale cache / rejected stored password — drop the session cache and
        // prompt. The stored one is KEPT (#5156): only a password the user
        // types and that then succeeds replaces it (handleSudoSubmit).
        sudoPasswordRef.current = null;
        if (fromStore) {
          frontendLog("file_editor", "stored sudo password was rejected; kept, prompting");
        }
      }
    } finally {
      setSaving(false);
    }
    // No usable cached/stored password — the interactive prompt is opened here
    // and the write only happens when the user authorizes it. The confirmed
    // success (and any deferred "Save and close") is therefore handled in
    // handleSudoSubmit, not here.
    setSudoAttemptBoth(1);
    setSudoDialogOpen(true);
    return "prompting";
  }, [
    content,
    saving,
    credentialStoreUnlocked,
    hostLabel,
    attemptElevatedWrite,
    applyElevatedSuccess,
    setSudoAttemptBoth,
  ]);

  // Handle a password submitted from the sudo prompt: verify it, then persist /
  // cache / re-prompt / give up per the outcome and the 3-attempt limit.
  const handleSudoSubmit = useCallback(
    async (password: string, opts: SudoAuthorizeOptions) => {
      if (content === null || sudoInFlightRef.current) return;
      sudoInFlightRef.current = true;
      const bufferContent = content;
      setSudoBusy(true);
      setSaveError(null);
      let outcome: Awaited<ReturnType<typeof attemptElevatedWrite>>;
      try {
        outcome = await attemptElevatedWrite(password, bufferContent);
      } finally {
        sudoInFlightRef.current = false;
        setSudoBusy(false);
      }

      if (outcome === "success") {
        applyElevatedSuccess(bufferContent, password, opts.rememberForSession);
        if (opts.persistToStore && hostLabel) {
          // Saved only once the write succeeded, as the connect prompt saves
          // only once the connect succeeded: ask where to store it when no
          // store is chosen yet, and ask to unlock a locked store (#8651).
          try {
            await saveAfterStorageChoice(async () => {
              const status = useAppStore.getState().credentialStoreStatus;
              if (status?.status === "locked" && !(await useAppStore.getState().requestUnlock())) {
                frontendLog("file_editor", "sudo password not saved: store left locked");
                return;
              }
              await storeCredential(hostLabel, "sudo_password", password);
            });
          } catch (err) {
            frontendLog("file_editor", `failed to persist sudo password: ${errorMessage(err)}`);
          }
        }
        setSudoDialogOpen(false);
        setSudoAttemptBoth(1);
        // The elevated write actually landed — only now honour a deferred
        // "Save and close" that opened this prompt.
        const closeReq = pendingSudoCloseRef.current;
        pendingSudoCloseRef.current = null;
        answerQuestion(sudoAnswerRef, { saved: true });
        if (closeReq) closeTab(closeReq.tabId, closeReq.panelId);
        return;
      }
      if (outcome === "error") {
        // Non-password failure: dismiss the prompt, keep the buffer, show banner.
        // The save did not happen, so drop any deferred close and keep the tab.
        setSudoDialogOpen(false);
        setSudoAttemptBoth(1);
        pendingSudoCloseRef.current = null;
        answerQuestion(sudoAnswerRef, { saved: false, reason: SAVE_FAILED });
        return;
      }
      // Wrong password: re-prompt until the attempt limit, then fall to #969.
      const attempt = sudoAttemptRef.current;
      if (attempt >= MAX_SUDO_ATTEMPTS) {
        setSudoDialogOpen(false);
        setSudoAttemptBoth(1);
        // Give up without a write: keep the buffer and drop any deferred close.
        pendingSudoCloseRef.current = null;
        const reason = `Incorrect sudo password: ${MAX_SUDO_ATTEMPTS} attempts failed.`;
        answerQuestion(sudoAnswerRef, { saved: false, reason });
        setSaveError({
          verb: "save",
          title: `Couldn't save ${fileName}`,
          reason,
          permission: false,
          connectionLost: false,
          hint: null,
        });
        return;
      }
      setSudoAttemptBoth(attempt + 1);
    },
    [
      content,
      attemptElevatedWrite,
      applyElevatedSuccess,
      hostLabel,
      setSudoAttemptBoth,
      closeTab,
      fileName,
    ]
  );

  const handleSudoCancel = useCallback(() => {
    setSudoDialogOpen(false);
    setSudoAttemptBoth(1);
    // Cancelling the prompt means no write happened — abandon any deferred
    // "Save and close" so the tab (and its unsaved buffer) stays open.
    pendingSudoCloseRef.current = null;
    answerQuestion(sudoAnswerRef, { saved: false, reason: SAVE_QUESTION_CANCELLED });
  }, [setSudoAttemptBoth]);

  // "Save a copy" (#1330, #7097, #8662) is one flow with two destinations. Both
  // write the current buffer, unsaved edits included; the opened file and the
  // tab's dirty state stay as they are.
  //
  // On this computer: the native Save dialog picks the file (and asks the OS's
  // own Replace question). It needs no session, so it keeps the work safe while
  // the connection is gone. Returns whether a copy was written.
  const saveLocalCopy = useCallback(async (): Promise<boolean> => {
    if (content === null) return false;
    const buffer = content;
    const target = await save({ title: "Save a copy on this computer", defaultPath: fileName });
    if (!target) return false;
    try {
      await localWriteFile(target, textForDisk(buffer, bomRef.current));
      // toast-policy: no-in-place-surface — the copy is a file the editor does not show
      toast.success(`Saved a copy to ${target}`);
      frontendLog("file_editor", `saved a local copy of ${effectivePath} to ${target}`);
      return true;
    } catch (err) {
      frontendError("file_editor", `local copy of ${effectivePath} failed: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't save a copy of ${quoteName(fileName)}`, reason: err });
      return false;
    }
  }, [content, fileName, effectivePath]);

  // On the remote host: never over an existing file unasked. The first write
  // is exclusive; a refusal because the path exists opens the Replace prompt,
  // and only its Replace writes again with `overwrite` (#8662).
  const writeRemoteCopy = useCallback(
    async (destPath: string, overwrite: boolean): Promise<void> => {
      if (content === null || !advancedOps) return;
      const buffer = content;
      // Retry writes the same buffer to the same path again (#7098).
      const writeCopy = async (): Promise<void> => {
        if (saveCopyInFlightRef.current) return;
        saveCopyInFlightRef.current = true;
        setSaveCopyBusy(true);
        const toastId = toast.loading(`Saving a copy to ${destPath}…`);
        try {
          await advancedOps.writeContent(destPath, buffer, overwrite);
          // toast-policy: no-in-place-surface — the copy is a file the editor does not show
          toast.success(`Saved a copy to ${destPath}`, { id: toastId });
          setSaveCopyDialogOpen(false);
          frontendLog("file_editor", `saved a copy of ${meta.filePath} to ${destPath}`);
        } catch (err) {
          if (!overwrite && isAlreadyExistsError(err)) {
            toast.dismiss(toastId);
            setSaveCopyReplacePath(destPath);
            return;
          }
          toast.failure({
            title: `Couldn't save a copy of \u201c${fileName}\u201d`,
            reason: err,
            retry: () => void writeCopy(),
            id: toastId,
          });
          frontendLog(
            "file_editor",
            `save a copy of ${meta.filePath} failed: ${errorMessage(err)}`
          );
        } finally {
          saveCopyInFlightRef.current = false;
          setSaveCopyBusy(false);
        }
      };
      await writeCopy();
    },
    [content, advancedOps, meta.filePath, fileName]
  );

  // The dialog's submit. The one in-flight ref drops a second start (a repeated
  // Enter, a double click) while a write is still running (#8651). A remote
  // write takes the ref inside `writeRemoteCopy`, so its toast Retry is guarded
  // too; a local copy takes it here.
  const handleSaveCopySubmit = useCallback(
    async (target: SaveCopyTarget): Promise<void> => {
      if (saveCopyInFlightRef.current) return;
      if (target.kind === "remote") {
        await writeRemoteCopy(target.path, false);
        return;
      }
      saveCopyInFlightRef.current = true;
      try {
        if (await saveLocalCopy()) setSaveCopyDialogOpen(false);
      } finally {
        saveCopyInFlightRef.current = false;
      }
    },
    [saveLocalCopy, writeRemoteCopy]
  );

  const handleSaveCopyReplace = useCallback(async (): Promise<void> => {
    const destPath = saveCopyReplacePath;
    setSaveCopyReplacePath(null);
    if (!destPath) return;
    await writeRemoteCopy(destPath, true);
  }, [saveCopyReplacePath, writeRemoteCopy]);

  // Where a copy can go: the remote host only while an SFTP session is up;
  // otherwise this computer, straight to the native Save dialog.
  const canCopyRemote = !!advancedOps && !remoteLinkDown;
  const openSaveCopy = useCallback(() => {
    if (canCopyRemote) setSaveCopyDialogOpen(true);
    else void saveLocalCopy();
  }, [canCopyRemote, saveLocalCopy]);
  // Before a remote write (#7097): stat the file and compare it with the
  // baseline from the load or the last save. The 4-second poll only runs while
  // the tab is visible and the window focused, so a change can land unseen; a
  // write would then overwrite it. On a moved mtime or size the file is re-read:
  // the same text (a touch, or our own write echoing back) is no change. A real
  // change shows the conflict banner (#1620) and the save stops to ask (#8663);
  // so does a file that is gone. The baseline moves to the new stat, so a save
  // after "Keep my changes" writes over it. Any other failed stat or read lets
  // the write go ahead; it reports its own failure.
  const remoteChangedBeforeSave = useCallback(async (): Promise<SaveGuardKind | null> => {
    const key = remoteBaselineKey;
    const sessionId = meta.sessionBrowser?.sessionId;
    if (!key || !sessionId || remoteBaselineRef.current.key !== key) return null;
    let current: RemoteStat;
    try {
      const entry = await sessionStat(sessionId, effectivePath);
      current = { modified: entry.modified, size: entry.size };
    } catch (err) {
      frontendLog("file_editor", `pre-save stat failed for tab ${tabId}: ${errorMessage(err)}`);
      if (!isFileGoneFailure(err)) return null;
      setFileGone(true);
      return "gone";
    }
    if (!remoteStatChanged(remoteBaselineRef.current.value, current)) return null;
    let disk: string | null;
    try {
      disk = textOf(await readEffectiveFile());
    } catch (err) {
      frontendLog("file_editor", `pre-save read failed for tab ${tabId}: ${errorMessage(err)}`);
      return null;
    }
    remoteBaselineRef.current = { key, value: current };
    if (disk === savedContent) return null;
    frontendLog("file_editor", `remote change found before saving tab ${tabId}; not writing`);
    setDiskChangedWhileDirty(true);
    return "conflict";
  }, [
    remoteBaselineKey,
    meta.sessionBrowser,
    effectivePath,
    readEffectiveFile,
    savedContent,
    tabId,
  ]);

  // Save the current buffer. Returns a {@link SaveOutcome} so callers — in
  // particular "Save and close" — can tell an actual write (`saved`) apart from a
  // failure/cancel (`failed`), from a deferred elevated write whose prompt is
  // still open (`prompting`) and from a save that stopped to ask (`asking`).
  // This is what stops the tab being closed over a save that did not happen.
  //
  // One rule for local and remote files (#8663): while the file changed outside
  // the editor or is gone, a Save asks first (Overwrite / Reload / Compare, or
  // Re-create / Save a copy). `confirmed` is that question's yes.
  const handleSave = useCallback(
    async (opts?: { confirmed?: boolean }): Promise<SaveOutcome> => {
      if (content === null || saving) return "failed";
      // Text that is not UTF-8 is read-only: a save would rewrite its bytes (#8661).
      if (encodingReadonly) return "failed";
      const confirmed = opts?.confirmed === true;

      // The session is reconnecting or gone: a write now could only fail, so
      // say so in place (#7097, #8663). The link banner shows it and offers
      // Reconnect and save (#10112); while a reconnect already runs the save
      // waits for it and runs once the link is back.
      if (remoteBaselineKey && remoteLinkDown) {
        setSaveError(failureFor("save", new Error("not connected")));
        if (link === "reconnecting") retrySaveOnLinkUpRef.current = true;
        return "failed";
      }
      if (!confirmed && (diskChangedWhileDirty || fileGone)) {
        setSaveGuard(fileGone ? "gone" : "conflict");
        return "asking";
      }
      if (remoteBaselineKey && !confirmed) {
        setSaving(true);
        let found: SaveGuardKind | null;
        try {
          found = await remoteChangedBeforeSave();
        } finally {
          setSaving(false);
        }
        if (found) {
          setSaveGuard(found);
          return "asking";
        }
      }

      // Read-only remote file that has a shell, or an already-elevated session:
      // route through the sudo path instead of the direct write. Applies to an
      // SFTP-backed session transport (#2420). The sudo path returns `prompting`
      // when it opens the password dialog; the write (and any close) happens on
      // authorization, not here.
      if (advancedOps && (elevated || (writable === false && execCapable))) {
        return await saveElevated();
      }

      // First save of a scratch buffer: ask the user where to write it (Save As).
      // Until a destination is chosen there is nothing to write to disk — a
      // cancelled dialog is a non-write, so the tab must not be closed over it.
      let targetPath = scratchSavedPath ?? meta.filePath;
      if (isUnsavedScratch) {
        const chosen = await save({ title: "Save terminal content", defaultPath: meta.filePath });
        if (!chosen) return "failed";
        targetPath = chosen;
      }

      setSaving(true);
      setSaveError(null);
      try {
        // The file's BOM goes back with the buffer, so a save keeps its bytes (#8661).
        const onDisk = textForDisk(content, bomRef.current);
        if (meta.isRemote && meta.sessionBrowser) {
          await sessionWriteFileContent(meta.sessionBrowser.sessionId, meta.filePath, onDisk);
        } else {
          await localWriteFile(targetPath, onDisk);
        }
        setSavedContent(content);
        setFileGone(false);
        setDiskChangedWhileDirty(false);
        setDiskGrownSize(null);
        if (remoteBaselineKey) await recordRemoteBaseline();
        if (isUnsavedScratch) {
          // The scratch buffer now lives on disk; behave like a saved file and
          // reflect the chosen file name on the tab.
          setScratchSavedPath(targetPath);
          renameTab(tabId, getBasename(targetPath));
        }
        return "saved";
      } catch (err) {
        // Surface the failure: `savedContent` is left untouched, so the buffer
        // stays marked dirty/unsaved and the user can fix permissions and retry.
        // Also record it in the LogViewer so the failure is diagnosable later.
        frontendError(
          "file_editor",
          `save failed: ${err instanceof Error ? (err.stack ?? err.message) : errorMessage(err)}`
        );
        setSaveError(failureFor("save", err));
        return "failed";
      } finally {
        setSaving(false);
      }
    },
    [
      content,
      saving,
      encodingReadonly,
      isUnsavedScratch,
      scratchSavedPath,
      meta.filePath,
      meta.isRemote,
      meta.sessionBrowser,
      advancedOps,
      tabId,
      renameTab,
      elevated,
      writable,
      execCapable,
      saveElevated,
      remoteBaselineKey,
      remoteLinkDown,
      link,
      diskChangedWhileDirty,
      fileGone,
      remoteChangedBeforeSave,
      recordRemoteBaseline,
      failureFor,
    ]
  );

  // Keep saveRef up to date for Monaco keybinding
  saveRef.current = () => void handleSave();

  // A save that did not happen because the link is down (#10112): the link
  // banner says so and offers Reconnect and save, in place of a second banner
  // repeating the lost connection with a second primary.
  const linkSavePending =
    remoteLinkDown && saveError !== null && saveError.verb === "save" && saveError.connectionLost;

  // Revert to saved (#9233): the banner's undoable reload, offered while the
  // buffer is dirty and the file can be read; otherwise the reason why not.
  const revertRef = useRef({ run: () => {}, offReason: null as string | null });
  revertRef.current = {
    run: () => void handleReloadFromDisk(),
    offReason: isUnsavedScratch
      ? "This file isn't saved yet"
      : remoteLinkDown
        ? "Unavailable: the connection was lost"
        : fileGone
          ? `${fileName} was deleted or moved`
          : !isDirty
            ? "No unsaved changes"
            : null,
  };

  // The bulk close dialogs save this editor through the same save as its
  // own "Save and close" (#9148).
  // A save that stops to ask hands the dialog the answer to wait for (#9254).
  useEditorSave(tabId, async () => {
    const outcome = await handleSave();
    const result = saveResult(outcome);
    if (result.saved || (outcome !== "asking" && outcome !== "prompting")) return result;
    const ref = outcome === "asking" ? guardAnswerRef : sudoAnswerRef;
    answerQuestion(ref, { saved: false, reason: SAVE_QUESTION_CANCELLED });
    const answered = new Promise<EditorSaveResult>((resolve) => {
      ref.current = resolve;
    });
    return { ...result, answered };
  });
  // An editor that goes away answers for its question: nothing was written.
  useEffect(
    () => () => {
      answerQuestion(guardAnswerRef, { saved: false, reason: EDITOR_SAVE_UNAVAILABLE });
      answerQuestion(sudoAnswerRef, { saved: false, reason: EDITOR_SAVE_UNAVAILABLE });
    },
    []
  );

  // Toolbar Save button handler. The shared Button primitive drives its pending
  // ("Saving...") state off the returned promise, so this resolves to void; the
  // richer SaveOutcome is only consumed by the close-gating dialog handler. A
  // Save that must ask first opens the question and returns no promise, so the
  // button never flashes a success it did not have (#8663).
  const mustAskBeforeSave = diskChangedWhileDirty || fileGone;
  const handleSaveClick = useCallback((): Promise<void> | undefined => {
    if (mustAskBeforeSave) {
      setSaveGuard(fileGone ? "gone" : "conflict");
      return undefined;
    }
    return handleSave().then(() => undefined);
  }, [handleSave, mustAskBeforeSave, fileGone]);

  // The save question's answers (#8663). Overwrite / Re-create writes, then
  // finishes a "Save and close" that waited for it.
  // Each answer also tells a bulk close dialog's waiting save what it came to
  // (#9254); Cancel and the answers that do not write say why nothing was.
  const closeSaveGuard = useCallback((reason: string = SAVE_QUESTION_CANCELLED) => {
    setSaveGuard(null);
    pendingGuardCloseRef.current = null;
    answerQuestion(guardAnswerRef, { saved: false, reason });
  }, []);
  const handleGuardSave = useCallback(async (): Promise<void> => {
    const req = pendingGuardCloseRef.current;
    const answer = guardAnswerRef.current;
    guardAnswerRef.current = null;
    closeSaveGuard();
    const outcome = await handleSave({ confirmed: true });
    if (outcome === "prompting") {
      // The write now waits on the sudo prompt: so do the close and the answer.
      if (req) pendingSudoCloseRef.current = req;
      if (answer) {
        answerQuestion(sudoAnswerRef, { saved: false, reason: SAVE_QUESTION_CANCELLED });
        sudoAnswerRef.current = answer;
      }
      return;
    }
    answer?.(saveResult(outcome));
    if (req && outcome === "saved") closeTab(req.tabId, req.panelId);
  }, [closeSaveGuard, handleSave, closeTab]);
  const handleGuardReload = useCallback(() => {
    closeSaveGuard(SAVE_RELOADED_INSTEAD);
    void handleReloadFromDisk();
  }, [closeSaveGuard, handleReloadFromDisk]);
  const handleGuardCompare = useCallback(() => {
    closeSaveGuard(SAVE_COMPARING_INSTEAD);
    void handleCompare();
  }, [closeSaveGuard, handleCompare]);
  const handleGuardSaveCopy = useCallback(() => {
    closeSaveGuard(SAVE_COPY_INSTEAD);
    openSaveCopy();
  }, [closeSaveGuard, openSaveCopy]);

  // "Close tab" on the deleted-file banner: a dirty buffer asks first, through
  // the same unsaved-changes prompt as the tab's X.
  const handleGoneClose = useCallback(() => {
    const panelId = panelIdOfTab(tabId);
    if (!panelId) return;
    if (isDirty) setPendingCloseRequest({ tabId, panelId });
    else closeTab(tabId, panelId);
  }, [tabId, isDirty, setPendingCloseRequest, closeTab]);

  // Retry on a failed reload or compare runs that action again.
  const retryReload = useCallback(() => {
    const kind = reloadRetryRef.current;
    if (kind === "discard") void handleReloadFromDisk();
    else if (kind === "large") void handleReloadLargeFile();
    else if (kind === "compare") void handleCompare();
    else if (kind === "auto") void reloadFromDisk();
  }, [handleReloadFromDisk, handleReloadLargeFile, handleCompare, reloadFromDisk]);

  const handleDialogCancel = useCallback(() => {
    setPendingCloseRequest(null);
  }, [setPendingCloseRequest]);

  const handleDialogJustClose = useCallback(() => {
    const req = pendingCloseRequest;
    setPendingCloseRequest(null);
    if (req) closeTab(req.tabId, req.panelId);
  }, [pendingCloseRequest, setPendingCloseRequest, closeTab]);

  const handleDialogSaveAndClose = useCallback(async () => {
    const req = pendingCloseRequest;
    setPendingCloseRequest(null);
    const outcome = await handleSave();
    if (outcome === "saved") {
      // The buffer was actually written — safe to close the tab.
      if (req) closeTab(req.tabId, req.panelId);
    } else if (outcome === "prompting") {
      // A sudo write is pending on the password dialog: defer the close until
      // that write succeeds (handleSudoSubmit). Cancelling the prompt clears
      // this and leaves the tab open.
      pendingSudoCloseRef.current = req;
    } else if (outcome === "asking") {
      // The save asks first (#8663): close only once Overwrite / Re-create wrote.
      pendingGuardCloseRef.current = req;
    }
    // `failed`: the save did not happen (error / cancelled Save-As) — keep the
    // tab open with its unsaved buffer and the error banner that says why.
  }, [pendingCloseRequest, setPendingCloseRequest, handleSave, closeTab]);

  const closeSaveBlockedReason = closeSaveBlocked({
    link,
    linkDown: remoteLinkDown,
    host: linkHost,
    readOnlyCopy: readOnly === "copy",
    encodingReadonly,
  });

  // Which terminal path-link requests this editor takes (#8834, #8872).
  const revealKey = editorRevealKey(meta.filePath, meta.sessionBrowser?.sessionId);

  const handleEditorMount = useCallback(
    (editor: monaco.editor.IStandaloneCodeEditor) => {
      editorRef.current = editor;

      // The tab's model outlives a re-mount (#9227), so it can hold text other
      // than what this editor loaded: the file changed on disk while no editor
      // showed it. This editor's buffer wins, as one undoable edit. The model
      // already normalised its line endings, so compare in its own.
      const kept = editor.getModel();
      const buffer = liveBufferRef.current.content;
      if (kept && buffer !== null) {
        const eol = kept.getEOL();
        if (kept.getValue() !== buffer.replace(/\r\n|\r|\n/g, eol)) {
          editor.executeEdits("termihub-remount", [
            { range: kept.getFullModelRange(), text: buffer, forceMoveMarkers: true },
          ]);
          editor.pushUndoStop();
        }
      }

      // A terminal path link asked for a line:col before the file loaded
      // (#8834; a remote file through its session, #8872).
      if (!meta.scratch) {
        const reveal = takeEditorReveal(revealKey);
        if (reveal) revealInEditor(editor, reveal);
      }

      // Gate link opens from file content through the scheme allowlist.
      registerSafeMonacoLinkOpener();

      // Tag Monaco's hidden input so the test bridge can target it with pressKey
      // (Ctrl+S, Ctrl+End, …). Monaco renders to a canvas with no addressable
      // input otherwise; this gives the keybinding/cursor path a stable testid.
      // The input is a `<textarea class="inputarea">` or, on EditContext engines
      // (WebView2), a `<div class="native-edit-context">` — tag whichever exists
      // so the harness works on every webview (#2689).
      tagMonacoInput(editor.getDomNode());
      tagMonacoSurface(editor.getDomNode());

      // Save, Find, Replace and Go to line are app actions with rebindable keys,
      // in the palette and the context menu (#8666); Monaco's keys for them and
      // its F1 palette are off.
      releaseMonacoKeys();
      unregisterCommandsRef.current?.();
      commandTargetRef.current = createEditorCommandTarget(tabId, editor, {
        save: () => void saveRef.current(),
        revert: () => revertRef.current.run(),
        revertUnavailableReason: () => revertRef.current.offReason,
        isSuperseded: () => supersededRef.current,
      });
      unregisterCommandsRef.current = registerEditorCommandTarget(commandTargetRef.current);

      // A dormant (zoom-superseded) instance never drives the global status bar —
      // the authoritative zoom-overlay copy owns it. The cursor listener
      // is still registered but reads `supersededRef` so it stays silent while
      // this instance is superseded.
      if (!supersededRef.current) {
        // Push initial status
        setEditorStatus(readEditorStatus(editor, fileStatusRef.current));
      }

      // Update cursor position on change
      editor.onDidChangeCursorPosition(() => {
        if (supersededRef.current) return;
        setEditorStatus(readEditorStatus(editor, fileStatusRef.current));
      });

      if (supersededRef.current) return;

      // Register actions for status bar interactions
      setEditorActions({
        setIndent: (tabSize: number, insertSpaces: boolean) => {
          const model = editor.getModel();
          if (!model) return;
          model.updateOptions({ tabSize, insertSpaces });
          setEditorStatus(readEditorStatus(editor, fileStatusRef.current));
        },
        toggleEol: () => {
          const model = editor.getModel();
          if (!model) return;
          const current = model.getEOL();
          const next =
            current === "\r\n"
              ? monaco.editor.EndOfLineSequence.LF
              : monaco.editor.EndOfLineSequence.CRLF;
          model.setEOL(next);
          setEditorStatus(readEditorStatus(editor, fileStatusRef.current));
        },
        setEol: (eol) => {
          const model = editor.getModel();
          if (!model || encodingReadonlyRef.current) return;
          setContent(applyEol(model, eol));
          setEolNoteDismissed(true);
          setEditorStatus(readEditorStatus(editor, fileStatusRef.current));
        },
        setLanguage: (languageId: string) => {
          const model = editor.getModel();
          if (!model) return;
          monaco.editor.setModelLanguage(model, languageId);
          setEditorStatus(readEditorStatus(editor, fileStatusRef.current));
        },
        // Drive caret navigation through Monaco's command API (not synthetic
        // keys) so the system-test harness can move the cursor deterministically
        // on every webview. onDidChangeCursorPosition (above) then updates the
        // status bar exactly as a real arrow key would (#2694).
        moveCursor: (direction, times) => moveEditorCursor(editor, direction, times),
      });
    },
    [tabId, setEditorStatus, setEditorActions, meta.scratch, revealKey]
  );

  // Unregister the editor's commands when it unmounts (#8666).
  useEffect(() => () => unregisterCommandsRef.current?.(), []);

  // A terminal path link on an already-open file moves its cursor (#8834, #8872).
  useEffect(() => {
    if (meta.scratch || supersededByZoom) return;
    return subscribeEditorReveal(revealKey, (target) => {
      // Still loading: the editor that mounts next takes the request.
      if (loading || !editorRef.current) return false;
      revealInEditor(editorRef.current, target);
      return true;
    });
  }, [revealKey, meta.scratch, supersededByZoom, loading]);

  // Push/clear status when visibility changes
  useEffect(() => {
    // A superseded (zoomed) instance leaves the global status bar entirely to the
    // authoritative zoom-overlay copy — it neither pushes nor clears, so it never
    // nulls or cross-sets the status the overlay is driving.
    if (supersededByZoom) return;
    if (isVisible && editorRef.current) {
      setEditorStatus(readEditorStatus(editorRef.current, fileStatusRef.current));
      setEditorActions({
        setIndent: (tabSize: number, insertSpaces: boolean) => {
          const model = editorRef.current?.getModel();
          if (!model) return;
          model.updateOptions({ tabSize, insertSpaces });
          if (editorRef.current)
            setEditorStatus(readEditorStatus(editorRef.current, fileStatusRef.current));
        },
        toggleEol: () => {
          const model = editorRef.current?.getModel();
          if (!model) return;
          const current = model.getEOL();
          const next =
            current === "\r\n"
              ? monaco.editor.EndOfLineSequence.LF
              : monaco.editor.EndOfLineSequence.CRLF;
          model.setEOL(next);
          if (editorRef.current)
            setEditorStatus(readEditorStatus(editorRef.current, fileStatusRef.current));
        },
        setEol: (eol) => {
          const model = editorRef.current?.getModel();
          if (!model || encodingReadonlyRef.current) return;
          setContent(applyEol(model, eol));
          setEolNoteDismissed(true);
          if (editorRef.current)
            setEditorStatus(readEditorStatus(editorRef.current, fileStatusRef.current));
        },
        setLanguage: (languageId: string) => {
          const model = editorRef.current?.getModel();
          if (!model) return;
          monaco.editor.setModelLanguage(model, languageId);
          if (editorRef.current)
            setEditorStatus(readEditorStatus(editorRef.current, fileStatusRef.current));
        },
        moveCursor: (direction, times) => {
          if (editorRef.current) moveEditorCursor(editorRef.current, direction, times);
        },
      });
    } else if (!isVisible) {
      setEditorStatus(null);
      setEditorActions(null);
    }
  }, [isVisible, supersededByZoom, setEditorStatus, setEditorActions]);

  // Re-push the status when the file facts change after mount (#8667): the
  // probe result arrives with the content, and converting or editing a mixed
  // file ends its "Mixed" state.
  useEffect(() => {
    if (supersededByZoom || !isVisible || !editorRef.current) return;
    setEditorStatus(readEditorStatus(editorRef.current, fileStatusRef.current));
  }, [
    fileStatus.encoding,
    fileStatus.encodingEditable,
    fileStatus.mixedEol,
    fileStatus.fileName,
    isVisible,
    supersededByZoom,
    setEditorStatus,
  ]);

  // Close this editor's tab from a full-pane state (loading, load error, large
  // file, binary file).
  const closeThisTab = useCallback(() => {
    const panelId = panelIdOfTab(tabId);
    if (panelId) closeTab(tabId, panelId);
  }, [tabId, closeTab]);

  // Binary pane and large-file guard, remote file (#8661, #8665): download it to
  // open it with another app, exactly as the file browser's Download does
  // (#9436): its folder picker, then its question when the name is taken.
  const downloader = useSessionFileDownloader(meta.sessionBrowser?.sessionId ?? null);
  const { downloadFile } = downloader;
  const handleBinaryDownload = useCallback(
    () => downloadFile(effectivePath),
    [downloadFile, effectivePath]
  );
  const downloadConflict = (
    <FileMoveConflictDialog
      pending={downloader.conflict.pendingConflict}
      onConfirm={downloader.conflict.confirmConflict}
      onKeepBoth={downloader.conflict.keepBothConflict}
      onCancel={downloader.conflict.cancelConflict}
      onBatchAnswer={downloader.conflict.answerBatch}
    />
  );

  // Binary pane and large-file guard, local file (#8661, #8665): show its folder
  // in the system file manager, as the file browser's double-click does.
  const handleShowInFolder = useCallback(() => {
    void showFileInFolder(effectivePath, fileName);
  }, [effectivePath, fileName]);

  // Clear status on unmount
  useEffect(() => {
    return () => {
      setEditorStatus(null);
      setEditorActions(null);
    };
  }, [setEditorStatus, setEditorActions]);

  // The one advisory notice shown at a time (#8665), most important first.
  const advisory: EditorAdvisory | null =
    encodingReadonly && textFile
      ? { kind: "encoding", encoding: textFile.encoding }
      : readOnly && !readonlyBannerDismissed
        ? { kind: "read-only", route: readOnly, remote: meta.isRemote, host: linkHost }
        : isFtpTab && writable === "unknown" && !ftpNoteDismissed
          ? { kind: "ftp" }
          : textFile?.lineEndings === "mixed" && !encodingReadonly && !eolNoteDismissed
            ? { kind: "line-endings", writesAs: dominantLineEnding(savedContent ?? "") }
            : null;
  const dismissAdvisory: Record<EditorAdvisory["kind"], () => void> = {
    encoding: () => {},
    "read-only": () => setReadonlyBannerDismissed(true),
    ftp: () => setFtpNoteDismissed(true),
    "line-endings": () => setEolNoteDismissed(true),
  };

  if (loading) {
    return (
      <div className={`file-editor ${!isVisible ? "file-editor--hidden" : ""}`}>
        <EditorLoadingPane
          fileName={fileName}
          onCancel={() => cancelLoadRef.current?.()}
          onClose={closeThisTab}
        />
      </div>
    );
  }

  if (error) {
    return (
      <div className={`file-editor ${!isVisible ? "file-editor--hidden" : ""}`}>
        <EditorLoadError
          failure={failureFor("open", error)}
          onRetry={() => setLoadNonce((n) => n + 1)}
          onReconnect={reconnectLink ? handleReconnectAndRetry : undefined}
          onClose={closeThisTab}
        />
      </div>
    );
  }

  // A binary file has no text to show or save (#8661): say so and offer the
  // system instead — never the editor, and no Retry, which cannot help.
  if (binaryFile) {
    const remote = meta.isRemote && !!meta.sessionBrowser;
    return (
      <div className={`file-editor ${!isVisible ? "file-editor--hidden" : ""}`}>
        <EditorBinaryFile
          fileName={fileName}
          onDownload={remote ? () => void handleBinaryDownload() : undefined}
          onShowInFolder={remote ? undefined : handleShowInFolder}
          onClose={closeThisTab}
        />
        {downloadConflict}
      </div>
    );
  }

  // Large-file guard: the file exceeds the threshold, so
  // its contents were NOT loaded. Warn the user and let them open it anyway —
  // nothing was read, so no buffer is at risk and closing the tab costs nothing.
  if (pendingLargeFile) {
    const remote = meta.isRemote && !!meta.sessionBrowser;
    return (
      <div className={`file-editor ${!isVisible ? "file-editor--hidden" : ""}`}>
        <EditorLargeFileGuard
          fileName={fileName}
          size={pendingLargeFile.size}
          onOpen={handleOpenLargeFile}
          onDownload={remote ? () => void handleBinaryDownload() : undefined}
          onShowInFolder={remote ? undefined : handleShowInFolder}
          onClose={closeThisTab}
        />
        {downloadConflict}
      </div>
    );
  }

  return (
    <div className={`file-editor ${!isVisible ? "file-editor--hidden" : ""}`}>
      <UnsavedChangesDialog
        open={pendingCloseRequest?.tabId === tabId}
        subject="file"
        name={meta.scratch ? undefined : fileName}
        onCancel={handleDialogCancel}
        onJustClose={handleDialogJustClose}
        // While Save is off, say why up front (#9231). A click keeps editing: a
        // lost link still raises its banner with Reconnect and retry (#8663).
        saveBlocked={closeSaveBlockedReason}
        onSaveAndClose={
          closeSaveBlockedReason && !remoteLinkDown ? handleDialogCancel : handleDialogSaveAndClose
        }
      />
      <div className="file-editor__toolbar" data-exec-capable={execCapable}>
        <div className="file-editor__path">
          {meta.isRemote && (
            <Badge
              icon={<MEANING_ICONS.host size={ICON_SIZE.xs} />}
              data-testid="file-editor-remote-badge"
            >
              Remote
            </Badge>
          )}
          {meta.isRemote && <EditorLinkBadge link={link} />}
          {/* The badges explain themselves in the shared tooltip, focusable so a
              keyboard user reaches it (#9873). */}
          {writable === false && (
            <Tooltip
              side="bottom"
              content={
                meta.permissions
                  ? `Read-only (${meta.permissions})`
                  : "Read-only — you don't have write access to this file"
              }
            >
              <Badge
                tone="warning"
                icon={<Lock size={ICON_SIZE.xs} />}
                tabIndex={0}
                data-testid="file-editor-readonly-badge"
              >
                Read-only
              </Badge>
            </Tooltip>
          )}
          {isFtpTab && (
            <Tooltip side="bottom" content={FTP_EDIT_LIMITS}>
              <Badge
                tone="info"
                icon={<Info size={ICON_SIZE.xs} />}
                tabIndex={0}
                data-testid="file-editor-ftp-badge"
              >
                FTP
              </Badge>
            </Tooltip>
          )}
          {elevated && (
            <Tooltip
              side="bottom"
              content="Elevated (sudo) edit mode — saves are written with root privileges"
            >
              <Badge
                tone="accent"
                icon={<ShieldCheck size={ICON_SIZE.xs} />}
                tabIndex={0}
                data-testid="file-editor-sudo-badge"
              >
                sudo
              </Badge>
            </Tooltip>
          )}
          {isUnsavedScratch && (
            <Badge icon={<FileEdit size={ICON_SIZE.xs} />} data-testid="file-editor-scratch-badge">
              Unsaved
            </Badge>
          )}
          {/* A path that is not valid UTF-8 shows as its lossy text (#7842). */}
          <EditorFilePath path={displayAddress(effectivePath)} />
        </div>
        {content !== null && !isUnsavedScratch && (
          <Button
            variant="ghost"
            size="sm"
            icon={<Copy size={ICON_SIZE.sm} />}
            onClick={openSaveCopy}
            tooltip="Write your current text, unsaved changes included, to another file"
            data-testid="file-editor-save-copy"
          >
            Save a copy…
          </Button>
        )}
        {readOnly === "sudo" ? (
          <Button
            variant="secondary"
            size="sm"
            icon={<ShieldCheck size={ICON_SIZE.sm} />}
            onClick={handleSaveClick}
            // Nothing to save yet is plainly off: there is no reason to give.
            disabled={!isDirty}
            disabledReason={null}
            pendingLabel="Saving…"
            errorToast={false}
            tooltip={saveWithSudoTitle(linkHost)}
            data-testid="file-editor-save-with-sudo"
          >
            Save with sudo…
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            icon={<Save size={ICON_SIZE.sm} />}
            onClick={handleSaveClick}
            // Off with a reason (#9873): it stays focusable and says why in the
            // shared tooltip, which a native title on a disabled button never
            // showed in WebKit. Nothing to save yet is plainly off.
            disabled={!isDirty}
            disabledReason={
              remoteLinkDown
                ? link === "reconnecting"
                  ? "Save waits until the connection is back"
                  : "Save is unavailable: the connection was lost"
                : encodingReadonly
                  ? "This file isn't UTF-8 — saving is off to keep its bytes intact"
                  : readOnly === "copy"
                    ? "This file is read-only — use “Save a copy…”"
                    : null
            }
            pendingLabel="Saving…"
            errorToast={false}
            tooltip={
              fileGone
                ? `${fileName} was deleted or moved — saving asks before re-creating it`
                : diskChangedWhileDirty
                  ? `This file changed ${location.on} — saving asks before overwriting`
                  : withActionAccelerator(isUnsavedScratch ? "Save as…" : "Save", "editor-save")
            }
            data-testid="file-editor-save"
          >
            {isUnsavedScratch ? "Save as…" : "Save"}
          </Button>
        )}
      </div>
      {/*
        The notices above the buffer (#8665), all on the shared pane notice and
        in one order, so they never stack into a wall: the connection first,
        then the file's state outside the editor (deleted or moved, changed,
        grown too large), then a failed save or reload, then at most one
        advisory (encoding, read-only, FTP, line endings), the next showing
        once that one is dismissed.
      */}
      {meta.isRemote && (
        <EditorLinkBanner
          link={link}
          host={linkHost}
          dirty={isDirty}
          onReconnect={reconnectLink}
          onStartNewShell={startNewShell}
          savePendingFile={linkSavePending ? fileName : null}
          onReconnectAndSave={handleReconnectAndSave}
          onSaveLocalCopy={async () => {
            await saveLocalCopy();
          }}
        />
      )}
      {fileGone && (
        <FileGoneBanner
          fileName={fileName}
          host={meta.isRemote ? location.from : null}
          onRecreate={() => void handleSave({ confirmed: true })}
          onSaveCopy={openSaveCopy}
          onClose={handleGoneClose}
        />
      )}
      {diskChangedWhileDirty && !fileGone && (
        <FileConflictBanner
          location={location}
          onReload={() => void handleReloadFromDisk()}
          onKeep={handleKeepMyChanges}
          onCompare={() => void handleCompare()}
          grownSize={diskGrownSize}
        />
      )}
      {largeReloadSize !== null && (
        <LargeReloadNotice
          size={largeReloadSize}
          location={location}
          onReload={handleReloadLargeFile}
          onDismiss={() => setLargeReloadSize(null)}
        />
      )}
      {saveError && !linkSavePending && (
        <SaveErrorBanner
          failure={saveError}
          onRetry={
            saveError.verb === "save"
              ? () => void handleSave()
              : reloadRetryRef.current
                ? retryReload
                : undefined
          }
          onReconnect={
            saveError.verb === "save" && reconnectLink ? handleReconnectAndSave : undefined
          }
          onRetryWithSudo={
            canRetryWithSudo && !saveError.connectionLost
              ? () => {
                  setSaveError(null);
                  void saveElevated();
                }
              : undefined
          }
          onSaveLocalCopy={() => void saveLocalCopy()}
          onDismiss={() => {
            retrySaveOnLinkUpRef.current = false;
            reloadRetryRef.current = null;
            setSaveError(null);
          }}
        />
      )}
      {advisory && (
        <EditorAdvisoryNotice advisory={advisory} onDismiss={dismissAdvisory[advisory.kind]} />
      )}
      <SaveGuardDialog
        kind={saveGuard}
        fileName={fileName}
        location={location}
        onSave={handleGuardSave}
        onReload={handleGuardReload}
        onCompare={handleGuardCompare}
        onSaveCopy={handleGuardSaveCopy}
        onCancel={() => closeSaveGuard()}
      />
      {compareTheirs !== null && (
        <CompareDialog
          open
          fileName={fileName}
          location={location}
          theirs={compareTheirs}
          yours={content ?? ""}
          language={detectedLanguage}
          theme={monacoTheme}
          onReload={() => void handleReloadFromDisk()}
          onKeep={handleKeepMyChanges}
          onClose={() => setCompareTheirs(null)}
        />
      )}
      <SudoPromptDialog
        open={sudoDialogOpen}
        hostLabel={hostLabel ?? meta.filePath}
        targetPath={meta.filePath}
        attempt={sudoAttempt}
        maxAttempts={MAX_SUDO_ATTEMPTS}
        busy={sudoBusy}
        onSubmit={handleSudoSubmit}
        onCancel={handleSudoCancel}
      />
      <SaveCopyDialog
        open={saveCopyDialogOpen}
        defaultPath={suggestedSaveCopyPath(effectivePath, remoteHome)}
        hostName={linkHost}
        busy={saveCopyBusy}
        onSubmit={(target) => void handleSaveCopySubmit(target)}
        onCancel={() => setSaveCopyDialogOpen(false)}
      />
      <ConfirmDialog
        open={saveCopyReplacePath !== null}
        variant="warn"
        title="Replace the existing file?"
        message={
          <p>
            <code>{saveCopyReplacePath}</code> already exists. Replace it with your copy, or go back
            and choose another path.
          </p>
        }
        confirmLabel="Replace"
        confirmVariant="danger"
        onConfirm={handleSaveCopyReplace}
        onCancel={() => setSaveCopyReplacePath(null)}
        testIdBase="save-copy-replace"
        data-testid="save-copy-replace-dialog"
      />
      <EditorContextMenu
        className="file-editor__editor-container"
        getEditor={() => editorRef.current}
        getTarget={() => commandTargetRef.current}
      >
        <Editor
          defaultValue={content ?? ""}
          path={monacoPath}
          language={detectedLanguage}
          theme={monacoTheme}
          // Kept across re-mounts with the tab's unsaved edits and undo history;
          // disposed when the tab closes (#9227).
          keepCurrentModel
          onChange={(value) => setContent(value ?? "")}
          onMount={handleEditorMount}
          options={{
            automaticLayout: true,
            minimap: { enabled: false },
            ...editorFont,
            wordWrap: "on",
            scrollBeyondLastLine: false,
            // The app's context menu replaces Monaco's, whose "Command Palette"
            // item opened a second palette (#8666).
            contextmenu: false,
            // Text that is not UTF-8 stays untouched (#8661).
            readOnly: encodingReadonly,
            // Under the test bridge, force Monaco's classic textarea input so the
            // harness can drive cursor keys deterministically on every webview
            // (#2694). No-op in production. See `testInputEditorOptions`.
            ...testInputEditorOptions(isTestBridgeEnabled()),
          }}
        />
      </EditorContextMenu>
    </div>
  );
}
