import type { ReactNode } from "react";
import { CheckCircle2, Info } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/** The glyph of each kind; a warning or failure never differs by colour alone. */
const INLINE_STATUS_ICONS = {
  success: CheckCircle2,
  info: Info,
  warning: MEANING_ICONS.warning,
  error: MEANING_ICONS.failure,
} as const;

/** Props for {@link InlineStatus}. */
export interface InlineStatusProps {
  /**
   * `success` for a confirmed result, `info` for a neutral note, `warning`
   * for something that wants a look but did not fail (a blocked schedule, a
   * shortcut that is taken, #8406), `error` for a failed result shown in place
   * (a failed connection test, #6645).
   */
  kind: "success" | "info" | "warning" | "error";
  /**
   * The status text; `null` renders an empty (still announced) live region.
   * May hold inline links (the editor's "Still needed" fields, #7912).
   */
  message: ReactNode;
  /** Optional quieter second part of the line. */
  detail?: string;
  /** `data-testid` for the line. */
  testId?: string;
  /**
   * `id` of the line, so the control it is about can point its
   * `aria-describedby` at it (a field's failure, #8616).
   */
  id?: string;
  /**
   * `status` (default): a polite live region. `alert`: announced at once, for
   * a failure the user has to notice (a failed "Load more" page, #7822).
   */
  role?: "status" | "alert";
}

/**
 * The result of an action, shown where the action was taken (#5859): the
 * design-system rule is "feedback is visible in place; toast only when it
 * isn't". Use it beside the button whose result has no other on-screen state
 * (a connection test in an editor tab). A polite live region, so a screen
 * reader announces it the way it would a toast. Same look as a dialog's inline
 * status line (#5830).
 */
export function InlineStatus({
  kind,
  message,
  detail,
  testId,
  id,
  role = "status",
}: InlineStatusProps) {
  const Icon = INLINE_STATUS_ICONS[kind];
  return (
    <div
      id={id}
      className="ui-inline-status"
      role={role}
      aria-live={role === "status" ? "polite" : undefined}
      data-kind={kind}
      data-testid={testId}
    >
      {message ? (
        <>
          <Icon className="ui-inline-status__icon" aria-hidden="true" />
          <span className="ui-inline-status__text">
            {message}
            {detail ? <span className="ui-inline-status__detail"> {detail}</span> : null}
          </span>
        </>
      ) : null}
    </div>
  );
}
