import { Chip } from "./Chip";
import "./ui.css";

/** Props of {@link NewMark}. */
export interface NewMarkProps {
  /** Placement from the consumer, such as a gap beside the text it marks. */
  className?: string;
  /**
   * Whether a screen reader reads the mark. Off where the row already says
   * "New" in its own words (the notification history's sr-only prefix).
   */
  announced?: boolean;
  "data-testid"?: string;
}

/**
 * The one "New" mark (#9232, #9308): on an entry nobody had seen when its list
 * was last looked at, such as a notification from before the panel opened or
 * an automation run from after the History was last open.
 */
export function NewMark({ className, announced = true, "data-testid": testId }: NewMarkProps) {
  return (
    <span
      className={className ? `ui-new-mark ${className}` : "ui-new-mark"}
      aria-hidden={announced ? undefined : "true"}
    >
      <Chip label="New" data-testid={testId} />
    </span>
  );
}
