import { Copy } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Disclosure } from "./Disclosure";
import { useState } from "react";
import type { ReactNode } from "react";
import { copyCrashDetails, CrashCopyError, type CrashDetails } from "@/utils/crashDetails";
import { errorMessage } from "@/utils/errorMessage";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";
import { frontendError } from "@/utils/frontendLog";
import { Button } from "./Button";
import { ICON_SIZE } from "./iconSize";
import { InlineStatus } from "./InlineStatus";
import "./ui.css";

/** After this many failed Retries in a row the hint says the crash keeps happening. */
export const KEEPS_FAILING_AFTER = 2;

/** The one way back a crash screen offers: Retry, Reload window or Close. */
export interface CrashFallbackAction {
  /** The button label. */
  label: string;
  /** Leading icon. */
  icon: ReactNode;
  /** What the button does. */
  onClick: () => void;
}

/** Props for {@link CrashFallback}. */
export interface CrashFallbackProps {
  /** What crashed, in plain words: "The Connections sidebar crashed". */
  title: string;
  /** One sentence on what still works ("Your sessions are still running."). */
  hint: string;
  /**
   * The hint after {@link KEEPS_FAILING_AFTER} failed Retries in a row, naming
   * the next step. Defaults to closing the tab.
   */
  keepsFailingHint?: string;
  /** A second line under the hint, e.g. what a window reload keeps. */
  note?: string;
  /** The caught render error. */
  error: Error;
  /** React's component stack for the throw. */
  componentStack?: string | null;
  /** Retries in a row that crashed again ({@link ErrorBoundary} counts them). */
  failedRetries?: number;
  /** Retry, Reload window or Close. */
  action: CrashFallbackAction;
  /**
   * A second way back, offered only once the crash keeps failing (after
   * {@link KEEPS_FAILING_AFTER} failed tries), e.g. the root's "Reload without
   * reopening tabs" (#9371). The keeps-failing hint should name it.
   */
  keepsFailingAction?: CrashFallbackAction;
  /**
   * Open Report a problem for this crash: it gets the crash, which the report
   * includes redacted (#9372). Omitted, the button is not shown.
   */
  onReport?: (crash: CrashDetails) => void;
  /** Open Export diagnostics. Omitted, the button is not shown. */
  onExportDiagnostics?: () => void | Promise<void>;
  /** Extra in-place content under the actions, e.g. an export's result line. */
  children?: ReactNode;
  /**
   * `page` fills a whole window (the root boundary), `region` fills a panel,
   * the sidebar or an overlay view's body, `dialog` sits in a Modal
   * whose title already names the crash (its own title is then not repeated).
   */
  size?: "page" | "region" | "dialog";
  /** Test hook for the fallback's root. */
  "data-testid"?: string;
}

type CopyStatus = { kind: "success" | "error"; message: string } | null;

/** The in-place result line for a failed copy. */
function copyFailureMessage(err: unknown): string {
  if (err instanceof CrashCopyError && err.stage === "redact") {
    return "Nothing was copied: the details could not be redacted.";
  }
  return `Couldn't copy the details: ${errorMessage(err instanceof CrashCopyError ? err.cause : err)}`;
}

/**
 * The one crash screen (#7018), shared by the root, panel, sidebar, overlay and
 * dialog boundaries. It names what crashed, says what still works, and offers a
 * way back (Retry / Reload window / Close), Copy error details (redacted, see
 * {@link copyCrashDetails}), Report a problem and Export diagnostics. The stack
 * sits behind "Show technical details". Results show in place, never as a
 * toast: at the root the toast host is gone with the rest of the tree.
 */
export function CrashFallback({
  title,
  hint,
  keepsFailingHint = "This keeps failing: report it, then close the tab.",
  note,
  error,
  componentStack,
  failedRetries = 0,
  action,
  keepsFailingAction,
  onReport,
  onExportDiagnostics,
  size = "region",
  children,
  "data-testid": testId = "crash-fallback",
}: CrashFallbackProps) {
  const [copyStatus, setCopyStatus] = useState<CopyStatus>(null);

  const handleCopy = async () => {
    setCopyStatus(null);
    try {
      await copyCrashDetails({ title, error, componentStack });
      setCopyStatus({
        kind: "success",
        message: `Error details copied. ${MASKED_IDENTIFIERS_NOTE}`,
      });
    } catch (err) {
      frontendError("crash", `copy error details failed: ${errorMessage(err)}`);
      setCopyStatus({ kind: "error", message: copyFailureMessage(err) });
    }
  };

  const keepsFailing = failedRetries >= KEEPS_FAILING_AFTER;
  const technical = [error.stack?.trim() || error.message, componentStack?.trim()]
    .filter(Boolean)
    .join("\n\nComponent stack:\n");

  return (
    <div className="ui-crash" data-size={size} role="alert" data-testid={testId}>
      <div className="ui-crash__body">
        {size !== "dialog" && (
          <h2 className="ui-crash__title">
            <MEANING_ICONS.failure
              className={`ui-crash__icon ${MEANING_TONE_CLASS.failure}`}
              size={ICON_SIZE.md}
              aria-hidden="true"
            />
            {title}
          </h2>
        )}
        <p className="ui-crash__message" data-testid={`${testId}-message`}>
          {error.message || "Unknown error"}
        </p>
        {keepsFailing ? (
          // The escalation names the way out, so it carries the warning glyph
          // and reads stronger than the first-crash hint (#9398).
          <p className="ui-crash__hint" data-keeps-failing="true" data-testid={`${testId}-hint`}>
            <MEANING_ICONS.warning
              className={`ui-crash__hint-icon ${MEANING_TONE_CLASS.warning}`}
              size={ICON_SIZE.sm}
              aria-hidden="true"
            />
            {keepsFailingHint}
          </p>
        ) : (
          <p className="ui-crash__hint" data-testid={`${testId}-hint`}>
            {hint}
          </p>
        )}
        {note && <p className="ui-crash__note">{note}</p>}
        <div className="ui-crash__actions">
          <Button
            variant="primary"
            icon={action.icon}
            onClick={action.onClick}
            data-testid={`${testId}-action`}
          >
            {action.label}
          </Button>
          {keepsFailing && keepsFailingAction && (
            <Button
              variant="secondary"
              icon={keepsFailingAction.icon}
              onClick={keepsFailingAction.onClick}
              data-testid={`${testId}-keeps-failing-action`}
            >
              {keepsFailingAction.label}
            </Button>
          )}
          <Button
            variant="secondary"
            icon={<Copy size={ICON_SIZE.xs} />}
            onClick={handleCopy}
            errorToast={false}
            data-testid={`${testId}-copy`}
          >
            Copy error details
          </Button>
          {onReport && (
            <Button
              variant="secondary"
              icon={<MEANING_ICONS.reportProblem size={ICON_SIZE.xs} />}
              onClick={() => onReport({ title, error, componentStack })}
              data-testid={`${testId}-report`}
            >
              Report a problem…
            </Button>
          )}
          {onExportDiagnostics && (
            <Button
              variant="secondary"
              icon={<MEANING_ICONS.exportDiagnostics size={ICON_SIZE.xs} />}
              onClick={onExportDiagnostics}
              errorToast={false}
              successFlash={false}
              data-testid={`${testId}-export`}
            >
              Export diagnostics…
            </Button>
          )}
        </div>
        <InlineStatus
          kind={copyStatus?.kind ?? "info"}
          message={copyStatus?.message ?? null}
          testId={`${testId}-copy-status`}
        />
        {children}
        <Disclosure
          className="ui-crash__details"
          data-testid={`${testId}-details`}
          summary="Show technical details"
        >
          <pre className="ui-crash__stack">{technical}</pre>
        </Disclosure>
      </div>
    </div>
  );
}
