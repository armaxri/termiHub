import { useCallback, useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Modal, Button, Field, Input, Spinner } from "@/components/ui";
import { FileListingError } from "@/components/Sidebar/FileListingError";
import { isImeComposing } from "@/utils/imeComposition";
import { listingFailureMessage } from "@/utils/fileOpError";
import type { RemoteFolderListing } from "./browseRemoteFiles";
import { RemoteDesktopFolderRows } from "./RemoteDesktopFolderRows";
import { ICON_SIZE } from "@/components/ui/iconSize";

interface RemoteDesktopUploadFolderDialogProps {
  /** Whether the dialog is open (controlled). */
  open: boolean;
  /** The file host the folder lives on (named in the label). */
  host: string;
  /** The pre-filled folder: the session's current upload folder. */
  defaultDir: string;
  /** List a folder's sub-folders on the side channel (resolving `~`). */
  listFolders: (dir: string) => Promise<RemoteFolderListing>;
  /** Confirm with the chosen (resolved, listed) folder. */
  onSubmit: (dir: string) => void;
  /** Dismiss without uploading. */
  onCancel: () => void;
}

type ListState =
  | { status: "loading"; target: string }
  | { status: "ready"; listing: RemoteFolderListing }
  | { status: "error"; target: string; message: string };

/**
 * "Upload to folder…" of the remote-desktop Files popover (#4192, picker
 * #4204): browse the side-channel host's folders (or type one; `~/…` is the
 * account's home), then pick the local files. The rows are the file list's
 * rows and cells, Up is the file browser's `upFolder`, and a failed listing is
 * the file browser's failure block with Retry (#8479). **Choose files…** only
 * confirms a folder that listed: a typed folder is listed first, and a folder
 * that could not be read is never offered.
 */
export function RemoteDesktopUploadFolderDialog({
  open,
  host,
  defaultDir,
  listFolders,
  onSubmit,
  onCancel,
}: RemoteDesktopUploadFolderDialogProps) {
  const [dir, setDir] = useState(defaultDir);
  const [list, setList] = useState<ListState>({ status: "loading", target: defaultDir });
  const request = useRef(0);
  // The parent passes a fresh function each render; listing must not re-run.
  const listRef = useRef(listFolders);
  listRef.current = listFolders;
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;

  /** List `target`; with `thenSubmit`, confirm it once it lists. */
  const load = useCallback((target: string, thenSubmit = false) => {
    const id = ++request.current;
    setDir(target);
    setList({ status: "loading", target });
    listRef
      .current(target)
      .then((listing) => {
        if (id !== request.current) return;
        setDir(listing.path);
        setList({ status: "ready", listing });
        if (thenSubmit) submitRef.current(listing.path);
      })
      .catch((err: unknown) => {
        if (id === request.current) {
          setList({ status: "error", target, message: listingFailureMessage(err, target) });
        }
      });
  }, []);

  useEffect(() => {
    if (!open) return;
    load(defaultDir);
  }, [open, defaultDir, load]);

  const trimmed = dir.trim();
  const current = list.status === "ready" ? list.listing.path : null;
  // Nothing to confirm while listing, nor a folder that could not be read.
  const cannotSubmit =
    !trimmed || list.status === "loading" || (list.status === "error" && trimmed === list.target);

  const handleSubmit = useCallback(() => {
    if (!trimmed) return;
    // A typed folder that is not listed yet is checked first.
    if (trimmed === current) onSubmit(trimmed);
    else load(trimmed, true);
  }, [trimmed, current, onSubmit, load]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isImeComposing(e) || e.key !== "Enter") return;
      e.preventDefault();
      // Enter on a typed folder that is not listed yet opens it first.
      if (trimmed && trimmed !== current) load(trimmed);
      else if (!cannotSubmit) handleSubmit();
    },
    [trimmed, current, cannotSubmit, load, handleSubmit]
  );

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      title="Upload to folder"
      description={`Files are uploaded to this folder on ${host}. Name clashes keep both files.`}
      data-testid="remote-desktop-upload-folder-dialog"
      footer={
        <>
          <Button
            variant="secondary"
            onClick={onCancel}
            data-testid="remote-desktop-upload-folder-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={<Upload size={ICON_SIZE.sm} />}
            onClick={handleSubmit}
            disabled={cannotSubmit}
            data-testid="remote-desktop-upload-folder-submit"
          >
            Choose files…
          </Button>
        </>
      }
    >
      <Field
        label={`Folder on ${host}`}
        htmlFor="remote-desktop-upload-folder"
        hint="Open a folder below, or type one (~ is your home folder)"
      >
        <Input
          id="remote-desktop-upload-folder"
          value={dir}
          onChange={(e) => setDir(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="~/Desktop"
          autoFocus
          data-testid="remote-desktop-upload-folder-input"
        />
      </Field>
      <div className="folder-picker rd-folder-picker" data-testid="remote-desktop-folder-picker">
        {list.status === "loading" && (
          <div className="folder-picker__status">
            <Spinner size="sm" label={null} />
            <span>Listing folders…</span>
          </div>
        )}
        {list.status === "error" && (
          <FileListingError
            error={list.message}
            onRetry={() => load(list.target)}
            testIdPrefix="remote-desktop-folder-picker-error"
            data-testid="remote-desktop-folder-picker-error"
          />
        )}
        {list.status === "ready" && (
          <RemoteDesktopFolderRows listing={list.listing} onOpen={(path) => load(path)} />
        )}
      </div>
    </Modal>
  );
}
