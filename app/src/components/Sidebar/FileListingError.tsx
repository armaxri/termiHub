import { X } from "lucide-react";
import { Button } from "@/components/ui";
import { ReconnectAndRetryButton } from "@/components/FileEditor/ReconnectAndRetryButton";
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
  /**
   * Reconnect the session, then list again (#8930). When given, it replaces
   * Retry as the primary action: the cause is a lost connection.
   */
  onReconnect?: () => void;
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
  onReconnect,
}: FileBrowserErrorActionsProps) {
  const stepBackLeads = permanent && onDismiss !== undefined;
  // A lost connection: Retry would fail again while the link is down, so the
  // one action that helps leads, as on the editor's failed open (#8314).
  const retry = onReconnect ? (
    <ReconnectAndRetryButton
      onClick={onReconnect}
      title="Reconnect the session, then list this folder again"
      testId={`${testIdPrefix}-reconnect`}
    />
  ) : (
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
   * Reconnect the session, then list again (#8930). Offered as "Reconnect
   * and retry" in place of Retry when the error says the connection was lost.
   */
  onReconnect?: (() => void) | null;
}

/**
 * A file listing's failure block: the failure glyph in the failure tone, the
 * reason, the "Retry won't help…" hint when the cause is permanent (#6522),
 * then Retry ("Reconnect and retry" for a lost connection the surface can
 * reconnect, #8930) and Close. The sidebar file browser, each transfer-view pane and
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
  onReconnect,
}: FileListingErrorProps) {
  const hint = permanentFailureHint(error);
  const reconnect = onReconnect && isConnectionLostFailure(error) ? onReconnect : undefined;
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
        permanent={hint !== null}
        currentFolder={currentFolder}
        onReconnect={reconnect}
      />
    </div>
  );
}
