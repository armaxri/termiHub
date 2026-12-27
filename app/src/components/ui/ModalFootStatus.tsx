import type { ReactNode } from "react";

/** Props for {@link ModalFootStatus}. */
export interface ModalFootStatusProps {
  /** The status line: "Still needed: …", why it cannot run, what a save does. */
  children: ReactNode;
  /** An extra class for the line's own look (e.g. the schedule's summary). */
  className?: string;
  /**
   * Whether the line takes its own full-width row above the actions (default).
   * `false` leaves it beside them, where a footer keeps a short line inline:
   * the connection editor's passed Test, in a wide pane (#8296, #9671).
   */
  ownRow?: boolean;
  /** ARIA role, e.g. `status` for a line that changes as the form does. */
  role?: string;
  /** Test hook. */
  "data-testid"?: string;
}

/**
 * An editor's status line in its footer, on its own full-width row above the
 * actions (#9665): the schedule and automation editors' {@link Modal} footers
 * and the connection editor's footer (#6702, #8296, #9671) all draw that row
 * with this one component and its one CSS rule (`.ui-modal__foot-status`).
 * Beside the buttons such a line was squeezed into a narrow column and wrapped
 * to four ragged lines; here it reads on one or two full lines and the actions
 * stay one row under it. The footer must be a wrapping flex row.
 */
export function ModalFootStatus({
  children,
  className,
  ownRow = true,
  role,
  "data-testid": testId,
}: ModalFootStatusProps) {
  return (
    <div
      className={[ownRow ? "ui-modal__foot-status" : null, className].filter(Boolean).join(" ")}
      role={role}
      data-testid={testId}
    >
      {children}
    </div>
  );
}
