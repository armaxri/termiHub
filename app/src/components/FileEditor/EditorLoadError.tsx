import { X } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

import type { EditorFailure } from "./remoteEditorSafety";

/** Props for {@link EditorLoadError}. */
export interface EditorLoadErrorProps {
  /** What did not open and why. */
  failure: EditorFailure;
  /** Read the file again. */
  onRetry: () => void;
  /** Close the tab. */
  onClose: () => void;
  /**
   * Reconnect the tab's session, then read the file again; offered when the
   * connection was lost and the session can be reconnected (#8314).
   */
  onReconnect?: () => void;
}

/**
 * The view in place of the editor when a file could not be read (#7097):
 * "Couldn't open <file>", the reason under it, then the ways on, so a failed
 * read is never a dead end. The primary action is the one that can help
 * (#8313, #8314): "Reconnect and retry" for a lost connection, Close tab for a
 * failure Retry cannot fix (a "Retry won't help…" hint says why), else Retry.
 */
export function EditorLoadError({ failure, onRetry, onClose, onReconnect }: EditorLoadErrorProps) {
  const reconnect = failure.connectionLost && onReconnect ? onReconnect : undefined;
  // Retry alone would only fail again while the link is down.
  const retryPrimary = failure.hint === null;
  return (
    <div className="file-editor__error" role="alert" data-testid="file-editor-error">
      <MEANING_ICONS.failure
        size={ICON_SIZE.lg}
        className={MEANING_TONE_CLASS.failure}
        aria-hidden="true"
        data-icon="failure"
      />
      <div className="file-editor__error-title" data-testid="file-editor-error-title">
        {failure.title}
      </div>
      <p className="file-editor__error-reason" data-testid="file-editor-error-reason">
        {failure.reason}
      </p>
      {failure.hint && (
        <p className="file-editor__error-reason" data-testid="file-editor-error-hint">
          {failure.hint}
        </p>
      )}
      <div className="file-editor__banner-actions">
        {reconnect && (
          <Button
            variant="primary"
            size="sm"
            icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
            onClick={reconnect}
            title="Reconnect the session, then open the file again"
            data-testid="file-editor-error-reconnect"
          >
            Reconnect and retry
          </Button>
        )}
        {!reconnect && (
          <Button
            variant={retryPrimary ? "primary" : "secondary"}
            size="sm"
            icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
            onClick={onRetry}
            data-testid="file-editor-error-retry"
          >
            Retry
          </Button>
        )}
        <Button
          variant={!reconnect && !retryPrimary ? "primary" : "secondary"}
          size="sm"
          icon={<X size={ICON_SIZE.sm} />}
          onClick={onClose}
          data-testid="file-editor-error-close"
        >
          Close tab
        </Button>
      </div>
    </div>
  );
}
