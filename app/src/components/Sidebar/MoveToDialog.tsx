import { useEffect, useMemo, useState } from "react";
import { Modal, Button, InlineStatus, Input } from "@/components/ui";
import type { FileEntry } from "@/types/connection";
import { describeEntries, type FileTransferOperation } from "@/utils/fileDragMove";
import { isImeComposing } from "@/utils/imeComposition";
import { joinPath, normalizeDirPath, parentDir } from "@/utils/paths";
import { displayAddress, isRawAddress, resolveTypedPath } from "@/utils/rawPath";
import { t } from "@/i18n/catalog";
import { open as openFolderDialog } from "@/services/nativeDialog";
import { pickPathOrReport } from "@/hooks/transferFeedback";
import { rememberMoveDestination } from "@/hooks/moveDestinations";
import { entryAddress } from "@/utils/undecodableName";
import { MoveToPicker } from "./MoveToPicker";

/** Why Move/Copy is off while the field names the items' own folder (#10184). */
export const SAME_FOLDER_REASON = "The items are already in this folder";

/**
 * Resolve a typed destination against the folder `base` it was typed in, or
 * `null` when it must be refused (#7866). The field shows a raw address as its
 * lossy text, so a typed text that keeps that shown prefix keeps its bytes; any
 * other text holding U+FFFD could name the lossy twin and is refused. Absolute
 * (`/`, `~`, `C:`) is used as-is, else it is joined onto `base` (on its bytes
 * when `base` is raw).
 */
function resolveDestination(typed: string, base: string): string | null {
  const resolved = resolveTypedPath(typed, base);
  if (resolved.kind === "lossy") return null;
  const path = resolved.path;
  return isRawAddress(path) || /^([/~]|[A-Za-z]:)/.test(path) ? path : joinPath(base, path);
}

/** What the dialog is moving/copying, or `null` when closed. */
export interface MoveToRequest {
  entries: FileEntry[];
  operation: FileTransferOperation;
}

interface MoveToDialogProps {
  request: MoveToRequest | null;
  /** The folder currently shown — the destination field's starting value. */
  currentPath: string;
  /** Run the move/copy into `destDir` (validation + conflict prompt happen there). */
  onSubmit: (request: MoveToRequest, destDir: string) => void | Promise<void>;
  onClose: () => void;
  /**
   * The entries are on this computer, so the OS folder picker can choose the
   * destination: the field gets a Browse… button (#9876).
   */
  browse?: boolean;
  /** The listing the browser shows for `currentPath`: its sub-folders are offered (#10184). */
  folders?: readonly FileEntry[];
  /** List another folder, for the picker's Up and opened folders (#10184). */
  listFolders?: (dir: string) => Promise<FileEntry[]>;
  /** The host's bookmark scope: its bookmarks and recent destinations (#10184). */
  bookmarkScope?: string | null;
}

/** A folder picked from the list: its shown text and the path it names (raw kept). */
interface Picked {
  text: string;
  path: string;
}

/**
 * The keyboard-reachable alternative to drag-to-move: "Move to…" /
 * "Copy to…" on a row or a multi-selection opens this dialog to pick or type
 * the destination folder, and submits through the same guarded move/copy path
 * as a drop. Under the field the picker offers Up, the sub-folders, the host's
 * bookmarks and its recent destinations (#10184); Move is off, with the reason
 * shown, while the field names the folder the items are already in.
 */
export function MoveToDialog({
  request,
  currentPath,
  onSubmit,
  onClose,
  browse = false,
  folders,
  listFolders,
  bookmarkScope = null,
}: MoveToDialogProps) {
  // A raw folder (#7842) is shown as its lossy text, never its raw address.
  const [dest, setDest] = useState(() => displayAddress(currentPath));
  // Why the typed destination was refused (#7866).
  const [error, setError] = useState<string | null>(null);
  // The folder last picked from the list, while the field still shows it.
  const [picked, setPicked] = useState<Picked | null>(null);

  // Re-seed whenever a new request opens the dialog.
  useEffect(() => {
    if (request) {
      setDest(displayAddress(currentPath));
      setError(null);
      setPicked(null);
    }
  }, [request, currentPath]);

  const trimmed = dest.trim();
  const verb = request?.operation === "copy" ? "Copy" : "Move";

  // The moved items (never a destination) and the folders they are in.
  const { excluded, ownFolders } = useMemo(() => {
    const paths = (request?.entries ?? []).map(entryAddress);
    return {
      excluded: new Set(paths),
      ownFolders: new Set(paths.map((p) => normalizeDirPath(parentDir(p)))),
    };
  }, [request]);

  /** The folder `text` names: a picked row's own path, else the typed path resolved. */
  const destinationOf = (text: string): string | null =>
    picked && text === picked.text ? picked.path : resolveDestination(text, currentPath);

  /** Every item is already in `dir`: moving there would do nothing. */
  const isOwnFolder = (dir: string) =>
    ownFolders.size === 1 && ownFolders.has(normalizeDirPath(dir));

  const destination = trimmed === "" ? null : destinationOf(trimmed);
  const sameFolder = destination !== null && isOwnFolder(destination);

  const pick = (path: string) => {
    const text = displayAddress(path);
    setDest(text);
    setPicked({ text, path });
    setError(null);
  };

  // The picker opens in the folder the field names, when it is a text path.
  const handleBrowse = async () => {
    if (!request) return;
    const typed = resolveDestination(trimmed, currentPath);
    const picked = await pickPathOrReport(`Choose a folder to ${verb.toLowerCase()} to`, () =>
      openFolderDialog({
        title: `${verb} ${describeEntries(request.entries)} to…`,
        directory: true,
        multiple: false,
        ...(typed && !isRawAddress(typed) && { defaultPath: typed }),
      })
    );
    if (!picked) return;
    setDest(picked);
    setPicked(null);
    setError(null);
  };

  /** Move/copy into `destDir`, unless the items are already there. */
  const submitTo = async (destDir: string) => {
    if (!request || isOwnFolder(destDir)) return;
    rememberMoveDestination(bookmarkScope, destDir);
    onClose();
    await onSubmit(request, destDir);
  };

  /** Enter on a picker row: move there (a row naming the own folder only fills the field). */
  const confirmRow = (path: string) => {
    pick(path);
    void submitTo(path);
  };

  const handleSubmit = async () => {
    if (!request || trimmed === "") return;
    const destDir = destinationOf(trimmed);
    if (destDir === null) {
      setError(t("files.typedPath.lossy"));
      return;
    }
    await submitTo(destDir);
  };

  return (
    <Modal
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`${verb} to…`}
      description={
        request ? `${verb} ${describeEntries(request.entries)} to another folder` : undefined
      }
      data-testid="move-to-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} data-testid="move-to-cancel">
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            disabled={trimmed === ""}
            disabledReasonId={sameFolder ? "move-to-same-folder" : undefined}
            data-testid="move-to-submit"
          >
            {verb}
          </Button>
        </>
      }
    >
      <div className="move-to-dialog ui-dialog-sections">
        <p className="move-to-dialog__target">
          {request ? `${verb} ${describeEntries(request.entries)}` : ""}
        </p>
        <div className="move-to-dialog__field">
          <label htmlFor="move-to-destination">Destination folder</label>
          <Input
            id="move-to-destination"
            size="sm"
            value={dest}
            spellCheck={false}
            autoFocus
            onChange={(e) => {
              setDest(e.target.value);
              setError(null);
            }}
            error={error !== null}
            aria-describedby={
              error ? "move-to-error" : sameFolder ? "move-to-same-folder" : undefined
            }
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            data-testid="move-to-destination"
            aria-label="Destination folder"
          />
          {browse && (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleBrowse}
              data-testid="move-to-browse"
            >
              Browse…
            </Button>
          )}
        </div>
        {error && (
          <InlineStatus
            kind="error"
            role="alert"
            id="move-to-error"
            message={error}
            testId="move-to-error"
          />
        )}
        {sameFolder && !error && (
          <InlineStatus
            kind="info"
            id="move-to-same-folder"
            message={SAME_FOLDER_REASON}
            testId="move-to-same-folder"
          />
        )}
        <MoveToPicker
          open={request !== null}
          currentPath={currentPath}
          folders={folders}
          listFolders={listFolders}
          bookmarkScope={bookmarkScope}
          excluded={excluded}
          selected={destination}
          onPick={pick}
          onConfirm={confirmRow}
        />
      </div>
    </Modal>
  );
}
