import { Download, FileEdit, FileWarning, FolderOpen, X } from "lucide-react";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { formatBytes } from "@/utils/formatters";

import { EditorStatePane } from "./EditorStatePane";

/** Props for {@link EditorLargeFileGuard}. */
export interface EditorLargeFileGuardProps {
  /** The file's name, as the tab shows it. */
  fileName: string;
  /** The file's size, in bytes. */
  size: number;
  /** Load the file into the editor despite its size. */
  onOpen: () => void;
  /** Download the remote file, to open it with another app. Offered for a remote file. */
  onDownload?: () => void;
  /** Show the local file in its folder, to open it with another app. Offered for a local file. */
  onShowInFolder?: () => void;
  /** Close the tab. */
  onClose: () => void;
}

/**
 * The view in place of the editor for a file over the large-file threshold,
 * whose contents were not read: Open anyway, the way to the system (Download a
 * remote file, Show a local one in its folder) and Close tab, on the shared
 * empty-state card in the warning tone (#8665).
 */
export function EditorLargeFileGuard({
  fileName,
  size,
  onOpen,
  onDownload,
  onShowInFolder,
  onClose,
}: EditorLargeFileGuardProps) {
  return (
    <EditorStatePane
      data-testid="file-editor-large-file-guard"
      icon={<FileWarning size={ICON_SIZE.xl} aria-hidden="true" />}
      tone="warning"
      title="This file is large"
      description={`${fileName} is ${formatBytes(size)}. Opening it in the editor loads the whole file into memory and may freeze or crash the app.`}
      action={
        <>
          <Button
            variant="primary"
            size="sm"
            icon={<FileEdit size={ICON_SIZE.sm} />}
            onClick={onOpen}
            data-testid="file-editor-large-file-open"
          >
            Open anyway
          </Button>
          {onDownload && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Download size={ICON_SIZE.sm} />}
              onClick={onDownload}
              tooltip="Download it to open it with an app on this computer"
              data-testid="file-editor-large-file-download"
            >
              Download
            </Button>
          )}
          {onShowInFolder && (
            <Button
              variant="secondary"
              size="sm"
              icon={<FolderOpen size={ICON_SIZE.sm} />}
              onClick={onShowInFolder}
              tooltip="Show it in its folder to open it with another app"
              data-testid="file-editor-large-file-show-folder"
            >
              Show in folder
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            icon={<X size={ICON_SIZE.sm} />}
            onClick={onClose}
            data-testid="file-editor-large-file-close"
          >
            Close tab
          </Button>
        </>
      }
    />
  );
}
