import { MonitorDown, ShieldCheck, X } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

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
 * offers no Retry (#8664), by the same rule a failed open uses.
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
  return (
    <div className="file-editor__save-error" role="alert" data-testid="file-editor-save-error">
      <MEANING_ICONS.failure
        size={ICON_SIZE.sm}
        className={MEANING_TONE_CLASS.failure}
        aria-hidden="true"
        data-icon="failure"
      />
      <span className="file-editor__save-error-text">
        <strong
          className="file-editor__save-error-title"
          data-testid="file-editor-save-error-title"
        >
          {failure.title}
        </strong>
        <span
          className="file-editor__save-error-reason"
          data-testid="file-editor-save-error-reason"
        >
          {failure.reason}
        </span>
        {failure.hint && (
          <span
            className="file-editor__save-error-reason"
            data-testid="file-editor-save-error-hint"
          >
            {failure.hint}
          </span>
        )}
      </span>
      <span className="file-editor__banner-actions">
        {reconnect && (
          <ReconnectAndRetryButton
            onClick={reconnect}
            title="Reconnect the session, then save the file again"
            testId="file-editor-save-error-reconnect"
          />
        )}
        {!reconnect && onRetry && retryCanHelp(failure) && (
          <Button
            variant="secondary"
            size="sm"
            icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
            onClick={onRetry}
            title={`Try the ${failure.verb} again`}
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
            title="Retry this save with sudo"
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
            title="Write your current text to a file on this computer"
            data-testid="file-editor-save-error-save-local"
          >
            Save a copy on this computer…
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<X size={ICON_SIZE.sm} />}
          onClick={onDismiss}
          title="Dismiss"
          aria-label="Dismiss save error"
          data-testid="file-editor-save-error-dismiss"
        />
      </span>
    </div>
  );
}
