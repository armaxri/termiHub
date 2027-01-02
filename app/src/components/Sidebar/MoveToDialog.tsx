import { useEffect, useState } from "react";
import { Modal, Button, InlineStatus, Input } from "@/components/ui";
import type { FileEntry } from "@/types/connection";
import { describeEntries, type FileTransferOperation } from "@/utils/fileDragMove";
import { isImeComposing } from "@/utils/imeComposition";
import { joinPath } from "@/utils/paths";
import { displayAddress, isRawAddress, resolveTypedPath } from "@/utils/rawPath";
import { t } from "@/i18n/catalog";
import { open as openFolderDialog } from "@/services/nativeDialog";
import { pickPathOrReport } from "@/hooks/transferFeedback";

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
}

/**
 * The keyboard-reachable alternative to drag-to-move: "Move to…" /
 * "Copy to…" on a row or a multi-selection opens this dialog to type the
 * destination folder, and submits through the same guarded move/copy path as a
 * drop.
 */
export function MoveToDialog({
  request,
  currentPath,
  onSubmit,
  onClose,
  browse = false,
}: MoveToDialogProps) {
  // A raw folder (#7842) is shown as its lossy text, never its raw address.
  const [dest, setDest] = useState(() => displayAddress(currentPath));
  // Why the typed destination was refused (#7866).
  const [error, setError] = useState<string | null>(null);

  // Re-seed whenever a new request opens the dialog.
  useEffect(() => {
    if (request) {
      setDest(displayAddress(currentPath));
      setError(null);
    }
  }, [request, currentPath]);

  const trimmed = dest.trim();
  const verb = request?.operation === "copy" ? "Copy" : "Move";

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
    setError(null);
  };

  const handleSubmit = async () => {
    if (!request || trimmed === "") return;
    const destDir = resolveDestination(trimmed, currentPath);
    if (destDir === null) {
      setError(t("files.typedPath.lossy"));
      return;
    }
    onClose();
    await onSubmit(request, destDir);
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
            aria-describedby={error ? "move-to-error" : undefined}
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
      </div>
    </Modal>
  );
}
