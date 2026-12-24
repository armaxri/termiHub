import { X } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { permanentFailureHint } from "@/utils/permanentFailureHint";
import "./FileBrowser.css";

/** Props for {@link FileBrowserErrorActions}. */
export interface FileBrowserErrorActionsProps {
  /** Re-invoke the directory listing. Returns a promise so Retry shows a pending state. */
  onRetry: () => void | Promise<void>;
  /**
   * Dismiss the error and return the browser to a usable state. Without it
   * there is no **Close** (a surface whose error has nothing to go back to).
   */
  onDismiss?: () => void;
  /** Root for the two controls' `data-testid`s (`<prefix>-retry` / `<prefix>-dismiss`). */
  testIdPrefix: string;
}

/**
 * Recovery controls shown on a failed directory listing: a **Retry**
 * that re-invokes the listing (driving the Button's async pending state) and a
 * **Close** that clears the error so the placeholder/banner is no longer a
 * dead-end. Composed from the shared `Button` primitive.
 */
export function FileBrowserErrorActions({
  onRetry,
  onDismiss,
  testIdPrefix,
}: FileBrowserErrorActionsProps) {
  return (
    <div className="file-browser__error-actions">
      <Button
        variant="secondary"
        size="sm"
        icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
        onClick={onRetry}
        data-testid={`${testIdPrefix}-retry`}
      >
        Retry
      </Button>
      {onDismiss && (
        <Button
          variant="ghost"
          size="sm"
          icon={<X size={ICON_SIZE.sm} />}
          onClick={onDismiss}
          data-testid={`${testIdPrefix}-dismiss`}
        >
          Close
        </Button>
      )}
    </div>
  );
}

/** Props for {@link FileListingError}. */
export interface FileListingErrorProps {
  /** Why the folder could not be listed. */
  error: string;
  /** List the folder again. Returns a promise so Retry shows a pending state. */
  onRetry: () => void | Promise<void>;
  /** Dismiss the error; without it the block offers only Retry. */
  onDismiss?: () => void;
  /** Root of the controls' test ids (`<prefix>-retry` / `<prefix>-dismiss`). */
  testIdPrefix: string;
  /** The block's own test id, when it needs one. */
  "data-testid"?: string;
}

/**
 * A file listing's failure block: the failure glyph in the failure tone, the
 * reason, the "Retry won't help…" hint when the cause is permanent (#6522),
 * then Retry and Close. The sidebar file browser, each transfer-view pane and
 * the remote desktop's "Upload to folder" picker (#8479) render this one
 * block (#8389), so a failed listing looks the same everywhere.
 */
export function FileListingError({
  error,
  onRetry,
  onDismiss,
  testIdPrefix,
  "data-testid": testId,
}: FileListingErrorProps) {
  const hint = permanentFailureHint(error);
  return (
    <div className="file-browser__error" role="alert" data-testid={testId}>
      <div className="file-browser__error-message">
        <MEANING_ICONS.failure
          size={ICON_SIZE.sm}
          className={MEANING_TONE_CLASS.failure}
          aria-hidden="true"
          data-icon="failure"
        />
        <span>{error}</span>
      </div>
      {hint && (
        <p className="file-browser__error-hint" data-testid={`${testIdPrefix}-hint`}>
          {hint}
        </p>
      )}
      <FileBrowserErrorActions
        onRetry={onRetry}
        onDismiss={onDismiss}
        testIdPrefix={testIdPrefix}
      />
    </div>
  );
}
