import { Download, FileX, FolderOpen, X } from "lucide-react";

import { Button, EmptyState } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Props for {@link EditorBinaryFile}. */
export interface EditorBinaryFileProps {
  /** The file's name, as the tab shows it. */
  fileName: string;
  /**
   * Download the remote file to this computer, to open it with another app.
   * Offered for a remote file.
   */
  onDownload?: () => void;
  /**
   * Show the local file in the system file manager, to open it with another
   * app. Offered for a local file.
   */
  onShowInFolder?: () => void;
  /** Close the tab. */
  onClose: () => void;
}

/**
 * The view in place of the editor for a binary file (#8661): the editor edits
 * text only, so a binary file is never shown as garbled, editable text whose
 * save would corrupt it. The way on is the system: download a remote file or
 * show a local one in its folder, then open it with the app that reads it.
 * Nothing here can be retried, so there is no Retry.
 */
export function EditorBinaryFile({
  fileName,
  onDownload,
  onShowInFolder,
  onClose,
}: EditorBinaryFileProps) {
  // One way to the system: a remote file downloads, a local one shows its folder.
  const systemAction = onDownload
    ? {
        label: "Download",
        icon: <Download size={ICON_SIZE.sm} />,
        onClick: onDownload,
        testId: "file-editor-binary-download",
        way: "Download it to open it with an app on this computer.",
      }
    : onShowInFolder
      ? {
          label: "Show in folder",
          icon: <FolderOpen size={ICON_SIZE.sm} />,
          onClick: onShowInFolder,
          testId: "file-editor-binary-show-folder",
          way: "Show it in its folder to open it with another app.",
        }
      : null;
  return (
    <div className="file-editor__state">
      <EmptyState
        variant="card"
        icon={<FileX size={ICON_SIZE.xl} aria-hidden="true" />}
        tone="warning"
        title={`${fileName} is a binary file`}
        description={`The editor opens text files only, so it can't show or change this one.${systemAction ? ` ${systemAction.way}` : ""}`}
        action={
          <>
            {systemAction && (
              <Button
                variant="primary"
                size="sm"
                icon={systemAction.icon}
                onClick={systemAction.onClick}
                data-testid={systemAction.testId}
              >
                {systemAction.label}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              icon={<X size={ICON_SIZE.sm} />}
              onClick={onClose}
              data-testid="file-editor-binary-close"
            >
              Close tab
            </Button>
          </>
        }
        data-testid="file-editor-binary"
      />
    </div>
  );
}
