import { useCallback, useEffect, type RefObject } from "react";
import { Download, FileDown, Upload } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button, Textarea, toast } from "@/components/ui";
import { CutName } from "@/components/ui/TruncatedText";
import { FileEntryIcon } from "@/components/Sidebar/FileRowCells";
import type { RemoteClipboardFile } from "@/types/remoteDesktop";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { RemoteDesktopClipboardImage } from "./RemoteDesktopClipboardImage";
import { RemoteDesktopPopover } from "./RemoteDesktopPopover";
import { RemoteDesktopClipboardActions } from "./RemoteDesktopClipboardActions";
import {
  RemoteDesktopPopoverAction,
  RemoteDesktopPopoverStatus,
  usePopoverStatus,
} from "./RemoteDesktopPopoverAction";

interface RemoteDesktopClipboardProps {
  /** The graphical session (null before it has an id: no image section). */
  sessionId: string | null;
  /** View-only sessions never send local data, so every "Send" is hidden. */
  viewOnly: boolean;
  /** The text box: the remote's copied text, or what the user typed. */
  draft: string;
  onDraftChange: (text: string) => void;
  /** Text the remote copied while the user was editing the box (#4836). */
  pendingRemoteText: string | null;
  /** Put the pending remote text into the box. */
  onUsePending: () => void;
  /**
   * Send the box's text to the remote clipboard. Resolves `true` once the
   * remote holds it (the popover confirms in place), `false` when it did not
   * happen (the caller has already said why).
   */
  onSend: () => Promise<boolean>;
  /** Files the remote copied (#1804). */
  files: RemoteClipboardFile[];
  /** Put the remote's copied files on this computer's clipboard; resolves how many. */
  onCopyFiles: () => Promise<number>;
  onClose: () => void;
  /** Where focus returns when the panel closes: the toolbar's Clipboard button. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * The toolbar's Clipboard popover (#8476): one section per kind of data —
 * **Text**, **Image**, **Files** — and every action names its direction
 * with one verb each way: **Send … to remote** (this computer → remote) and
 * **Copy … to this computer** (remote → this computer), Send always first
 * (#10076). Remote files are drawn with the file browser's file / folder glyph.
 *
 * A done action is confirmed in its section's status line, not in a toast:
 * the popover is open where the user clicked (#9887). Failures still toast.
 * An empty text box has nothing to send or copy, so both text actions are off
 * and say why — sending `""` would clear the remote clipboard.
 */
export function RemoteDesktopClipboard({
  sessionId,
  viewOnly,
  draft,
  onDraftChange,
  pendingRemoteText,
  onUsePending,
  onSend,
  files,
  onCopyFiles,
  onClose,
  returnFocusRef,
}: RemoteDesktopClipboardProps) {
  const { status: textStatus, show: showText, clear: clearTextStatus } = usePopoverStatus();
  const { status: filesStatus, show: showFiles } = usePopoverStatus();
  const empty = draft === "";

  // A confirmation is about the text that was sent or copied: once the box
  // holds other text it is stale.
  useEffect(() => {
    clearTextStatus();
  }, [draft, clearTextStatus]);

  const handleSend = useCallback(async () => {
    if (await onSend()) showText("success", "Text sent to remote");
  }, [onSend, showText]);

  const handleCopyFiles = useCallback(async () => {
    const count = await onCopyFiles();
    if (count > 0) {
      showFiles(
        "success",
        `${count} file${count === 1 ? "" : "s"} copied to this computer — paste into any app`
      );
    } else {
      showFiles("info", "No remote files to paste");
    }
  }, [onCopyFiles, showFiles]);

  const handleCopyText = useCallback(async () => {
    try {
      // Tauri clipboard plugin: navigator.clipboard rejects on macOS/WKWebView
      // when the window is not focused (#4327).
      await writeText(draft);
    } catch (err) {
      frontendLog("remote_desktop", `copy clipboard text failed: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't copy the text", reason: err });
      return;
    }
    showText("success", "Text copied to this computer");
  }, [draft, showText]);

  return (
    <RemoteDesktopPopover
      title="Clipboard"
      className="rd-clipboard"
      testId="remote-desktop-clipboard-panel"
      closeTestId="remote-desktop-clipboard-close"
      onClose={onClose}
      returnFocusRef={returnFocusRef}
    >
      <section className="rd-clipboard__section" aria-label="Text">
        <h3 className="rd-clipboard__heading">Text</h3>
        {pendingRemoteText !== null && (
          <div
            className="rd-clipboard__changed"
            role="status"
            data-testid="remote-desktop-clipboard-changed"
          >
            <span>The remote copied new text</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={onUsePending}
              data-testid="remote-desktop-clipboard-apply"
            >
              Use it
            </Button>
          </div>
        )}
        <Textarea
          className="rd-clipboard__text"
          aria-label="Clipboard text"
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          placeholder="Text the remote copies shows here. Type or paste text to send…"
          data-testid="remote-desktop-clipboard-text"
        />
        <RemoteDesktopClipboardActions
          send={
            !viewOnly && (
              <RemoteDesktopPopoverAction
                icon={Upload}
                label="Send to remote"
                onClick={handleSend}
                disabledReason={empty ? "Type or paste text to send" : null}
                pendingLabel="Sending…"
                data-testid="remote-desktop-clipboard-send"
              />
            )
          }
          copy={
            <RemoteDesktopPopoverAction
              icon={Download}
              label="Copy to this computer"
              disabledReason={empty ? "The box is empty" : null}
              onClick={handleCopyText}
              data-testid="remote-desktop-clipboard-copy-text"
            />
          }
        />
        <RemoteDesktopPopoverStatus
          status={textStatus}
          testId="remote-desktop-clipboard-text-status"
        />
      </section>
      {sessionId && <RemoteDesktopClipboardImage sessionId={sessionId} viewOnly={viewOnly} />}
      {files.length > 0 && (
        <section
          className="rd-clipboard__section"
          aria-label="Files"
          data-testid="remote-desktop-clipboard-files"
        >
          <h3 className="rd-clipboard__heading">Files</h3>
          <div className="rd-clipboard__files-list">
            {files.map((f) => (
              <span
                key={f.index}
                className="rd-clipboard__file"
                aria-label={`${f.name}, ${f.isDir ? "folder" : "file"}`}
              >
                <FileEntryIcon entry={{ isDirectory: f.isDir }} />
                <CutName text={f.name} tooltip />
              </span>
            ))}
          </div>
          <RemoteDesktopClipboardActions
            copy={
              <RemoteDesktopPopoverAction
                icon={FileDown}
                label="Copy files to this computer"
                onClick={handleCopyFiles}
                pendingLabel="Preparing…"
                data-testid="remote-desktop-clipboard-copy-files"
              />
            }
          />
          <RemoteDesktopPopoverStatus
            status={filesStatus}
            testId="remote-desktop-clipboard-files-status"
          />
        </section>
      )}
    </RemoteDesktopPopover>
  );
}
