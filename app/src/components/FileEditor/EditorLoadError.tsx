import { RotateCcw, X } from "lucide-react";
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
}

/**
 * The view in place of the editor when a file could not be read (#7097):
 * "Couldn't open <file>", the reason under it, then Retry and Close tab, so a
 * failed read is never a dead end.
 */
export function EditorLoadError({ failure, onRetry, onClose }: EditorLoadErrorProps) {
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
      <div className="file-editor__banner-actions">
        <Button
          variant="primary"
          size="sm"
          icon={<RotateCcw size={ICON_SIZE.sm} />}
          onClick={onRetry}
          data-testid="file-editor-error-retry"
        >
          Retry
        </Button>
        <Button
          variant="secondary"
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
