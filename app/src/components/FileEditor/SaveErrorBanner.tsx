import { MonitorDown, ShieldCheck } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

import { EditorNotice } from "./EditorNotice";
import { ReconnectAndRetryButton } from "./ReconnectAndRetryButton";
import { reconnectActionFor, retryCanHelp, type EditorFailure } from "./remoteEditorSafety";

/** Props for {@link SaveErrorBanner}. */
export interface SaveErrorBannerProps {
  /** What did not happen and why. */
  failure: EditorFailure;
  /**
   * Try the failed action (save or reload) again; hidden when absent or when
   * the failure's hint says Retry won't help (#8664).
   */
  onRetry?: () => void;
  /**
   * Reconnect the tab's session, then save again; offered in place of Retry
   * when the connection was lost and the session can be reconnected (#8391).
   */
  onReconnect?: () => void;
  /** Retry the save with sudo; hidden when absent. */
  onRetryWithSudo?: () => void;
  /** Write the buffer to a file on this computer; hidden when absent. */
  onSaveLocalCopy?: () => void;
  /** Hide the banner. */
  onDismiss: () => void;
}

/**
 * The banner for a failed save or reload (#969, #7097, #8663): "Couldn't save
 * <file>" or "Couldn't reload <file>", the plain
 * cause under it, then the safe ways on: Retry, Retry with sudo when a shell
 * can elevate, and "Save a copy on this computer…", which keeps the work with
 * no session at all. The buffer is never touched. A lost connection offers
 * "Reconnect and retry" in place of Retry, as a failed open does (#8391); a
 * failure Retry cannot fix carries the shared "Retry won't help…" hint and
 * offers no Retry (#8664), by the same rule a failed open uses. It is the
 * shared pane notice in the error tone (#8665). While the link is down a lost
 * connection is the link banner's alone (#10112): the editor shows the save
 * there, with Reconnect and save, and not in this banner.
 */
export function SaveErrorBanner({
  failure,
  onRetry,
  onReconnect,
  onRetryWithSudo,
  onSaveLocalCopy,
  onDismiss,
}: SaveErrorBannerProps) {
  const reconnect = reconnectActionFor(failure, onReconnect);
  const retry = !reconnect && onRetry && retryCanHelp(failure) ? onRetry : undefined;
  return (
    <EditorNotice
      tone="error"
      variant="save-error"
      data-testid="file-editor-save-error"
      icon={
        <MEANING_ICONS.failure
          size={PANE_NOTICE_ICON_SIZE}
          className={MEANING_TONE_CLASS.failure}
          aria-hidden="true"
          data-icon="failure"
        />
      }
      heading={<span data-testid="file-editor-save-error-title">{failure.title}</span>}
      subheading={<span data-testid="file-editor-save-error-reason">{failure.reason}</span>}
      announce="assertive"
      announcement={[failure.title, failure.reason, failure.hint].filter(Boolean).join(". ")}
      actions={
        <>
          {reconnect && (
            <ReconnectAndRetryButton
              onClick={reconnect}
              tooltip="Reconnect the session, then save the file again"
              testId="file-editor-save-error-reconnect"
            />
          )}
          {retry && (
            <Button
              variant="primary"
              size="sm"
              icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
              onClick={retry}
              tooltip={`Try the ${failure.verb} again`}
              data-testid="file-editor-save-error-retry"
            >
              Retry
            </Button>
          )}
          {onRetryWithSudo && (
            <Button
              variant="secondary"
              size="sm"
              icon={<ShieldCheck size={ICON_SIZE.sm} />}
              onClick={onRetryWithSudo}
              data-testid="file-editor-save-error-retry-sudo"
            >
              Retry with sudo
            </Button>
          )}
          {onSaveLocalCopy && (
            <Button
              variant="secondary"
              size="sm"
              icon={<MonitorDown size={ICON_SIZE.sm} />}
              onClick={onSaveLocalCopy}
              tooltip="Write your current text to a file on this computer"
              data-testid="file-editor-save-error-save-local"
            >
              Save a copy on this computer…
            </Button>
          )}
        </>
      }
      onDismiss={onDismiss}
      dismissLabel="Dismiss save error"
      dismissTestId="file-editor-save-error-dismiss"
    >
      {failure.hint && (
        <p className="ui-pane-notice__subheading" data-testid="file-editor-save-error-hint">
          {failure.hint}
        </p>
      )}
    </EditorNotice>
  );
}
