import type { ReactNode } from "react";

/** Props for {@link ModalFootStatus}. */
export interface ModalFootStatusProps {
  /** The status line: "Still needed: …", why it cannot run, what a save does. */
  children: ReactNode;
  /** An extra class for the line's own look (e.g. the schedule's summary). */
  className?: string;
  /** ARIA role, e.g. `status` for a line that changes as the form does. */
  role?: string;
  /** Test hook. */
  "data-testid"?: string;
}

/**
 * An editor's status line in a {@link Modal} footer, on its own full-width
 * row above the actions (#9665): the connection editor's footer layout (#6702,
 * #8296), shared by every Modal editor. Beside the buttons such a line was
 * squeezed into a narrow column and wrapped to four ragged lines; here it reads
 * on one or two full lines and the actions stay one row under it.
 */
export function ModalFootStatus({
  children,
  className,
  role,
  "data-testid": testId,
}: ModalFootStatusProps) {
  return (
    <div
      className={["ui-modal__foot-status", className].filter(Boolean).join(" ")}
      role={role}
      data-testid={testId}
    >
      {children}
    </div>
  );
}
