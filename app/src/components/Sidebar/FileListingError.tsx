import { X } from "lucide-react";
import { Button, Callout } from "@/components/ui";
import { isConnectionLostFailure } from "@/utils/fileOpError";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { permanentFailureHint } from "@/utils/permanentFailureHint";
import { quoteName } from "@/utils/joinWords";
import { getBasename } from "@/utils/paths";
import "./FileBrowser.css";

/** Props for {@link FileBrowserErrorActions}. */
interface FileBrowserErrorActionsProps {
  /** Re-invoke the directory listing. Returns a promise so Retry shows a pending state. */
  onRetry: () => void | Promise<void>;
  /**
   * Dismiss the error and return the browser to a usable state. Without it
   * there is no **Close** (a surface whose error has nothing to go back to).
   */
  onDismiss?: () => void;
  /** Root for the two controls' `data-testid`s (`<prefix>-retry` / `<prefix>-dismiss`). */
  testIdPrefix: string;
  /**
   * The cause will not pass by itself (no permission, gone): stepping back
   * leads and Retry becomes the quieter second action (#8804).
   */
  permanent?: boolean;
  /**
   * The folder still on screen. When given, Close reads "Stay in “name”" —
   * dismissing keeps that folder's listing.
   */
  currentFolder?: string;
}

/**
 * Recovery controls shown on a failed directory listing: a **Retry**
 * that re-invokes the listing (driving the Button's async pending state) and a
 * **Close** that clears the error so the placeholder/banner is no longer a
 * dead-end. Composed from the shared `Button` primitive.
 *
 * For a permanent cause the step back leads: Close comes first as the primary
 * action (worded "Stay in “folder”" when the shown folder is known) and Retry
 * follows as a ghost button (#8804).
 */
export function FileBrowserErrorActions({
  onRetry,
  onDismiss,
  testIdPrefix,
  permanent = false,
  currentFolder,
}: FileBrowserErrorActionsProps) {
  const stepBackLeads = permanent && onDismiss !== undefined;
  const retry = (
    <Button
      variant={stepBackLeads ? "ghost" : "secondary"}
      size="sm"
      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
      onClick={onRetry}
      data-testid={`${testIdPrefix}-retry`}
    >
      Retry
    </Button>
  );
  const dismiss = onDismiss && (
    <Button
      variant={stepBackLeads ? "primary" : "ghost"}
      size="sm"
      icon={<X size={ICON_SIZE.sm} />}
      onClick={onDismiss}
      data-testid={`${testIdPrefix}-dismiss`}
    >
      {stepBackLeads && currentFolder
        ? `Stay in ${quoteName(getBasename(currentFolder))}`
        : "Close"}
    </Button>
  );
  return (
    <div className="file-browser__error-actions">
      {stepBackLeads ? (
        <>
          {dismiss}
          {retry}
        </>
      ) : (
        <>
          {retry}
          {dismiss}
        </>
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
  /**
   * The folder still on screen — a failed listing keeps it. Close then reads
   * "Stay in “name”" when the cause is permanent (#8804).
   */
  currentFolder?: string;
  /**
   * The surface's lost-link line (`SessionLinkLine`) is showing (#8996).
   * It already names a dropped session and offers its way back, so a listing
   * that failed for a lost connection shows no second notice. Other causes
   * still show.
   */
  sessionLineShown?: boolean;
}

/**
 * A file listing's failure block, the shared danger `Callout` (#9718): the
 * failure glyph in the failure tone, the
 * reason, the "Retry won't help…" hint when the cause is permanent (#6522),
 * then Retry and Close. A lost connection while the surface's lost-link line
 * shows renders nothing: the line names it once, with its one Reconnect
 * (#8996). The sidebar file browser, each transfer-view pane and
 * the remote desktop's "Upload to folder" picker (#8479) render this one
 * block (#8389), so a failed listing looks the same everywhere.
 */
export function FileListingError({
  error,
  onRetry,
  onDismiss,
  testIdPrefix,
  "data-testid": testId,
  currentFolder,
  sessionLineShown = false,
}: FileListingErrorProps) {
  if (sessionLineShown && isConnectionLostFailure(error)) return null;
  const hint = permanentFailureHint(error);
  return (
    <Callout
      tone="danger"
      role="alert"
      className="file-browser__error"
      icon={
        <MEANING_ICONS.failure
          className={MEANING_TONE_CLASS.failure}
          aria-hidden="true"
          data-icon="failure"
        />
      }
      data-testid={testId}
      actions={
        <FileBrowserErrorActions
          onRetry={onRetry}
          onDismiss={onDismiss}
          testIdPrefix={testIdPrefix}
          permanent={hint !== null}
          currentFolder={currentFolder}
        />
      }
    >
      <p className="file-browser__error-message">{error}</p>
      {hint && <p data-testid={`${testIdPrefix}-hint`}>{hint}</p>}
    </Callout>
  );
}
