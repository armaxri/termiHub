import { X } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

import { EditorStatePane } from "./EditorStatePane";
import { ReconnectAndRetryButton } from "./ReconnectAndRetryButton";
import { reconnectActionFor, retryCanHelp, type EditorFailure } from "./remoteEditorSafety";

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
 * It is the shared empty-state card in the failure tone (#8665).
 */
export function EditorLoadError({ failure, onRetry, onClose, onReconnect }: EditorLoadErrorProps) {
  const reconnect = reconnectActionFor(failure, onReconnect);
  // A "Retry won't help…" hint demotes Retry below Close tab.
  const retryPrimary = retryCanHelp(failure);
  return (
    <EditorStatePane
      data-testid="file-editor-error"
      icon={
        <MEANING_ICONS.failure
          size={ICON_SIZE.xl}
          className={MEANING_TONE_CLASS.failure}
          aria-hidden="true"
          data-icon="failure"
        />
      }
      tone="failure"
      announce="alert"
      title={<span data-testid="file-editor-error-title">{failure.title}</span>}
      description={
        <>
          <span className="file-editor__state-line" data-testid="file-editor-error-reason">
            {failure.reason}
          </span>
          {failure.hint && (
            <span className="file-editor__state-line" data-testid="file-editor-error-hint">
              {failure.hint}
            </span>
          )}
        </>
      }
      action={
        <>
          {reconnect && (
            <ReconnectAndRetryButton
              onClick={reconnect}
              tooltip="Reconnect the session, then open the file again"
              testId="file-editor-error-reconnect"
            />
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
        </>
      }
    />
  );
}
