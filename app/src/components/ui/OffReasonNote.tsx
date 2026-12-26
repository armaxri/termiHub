/** One reason an action is off (#9023), as {@link OffReasonNote} shows it. */
export interface OffReason {
  /** The line's id: the off `Button`'s `disabledReasonId`. */
  id: string;
  /** What the line says, e.g. "Enter the password to connect." */
  text: string;
  /** Test hook for the line, by convention `<button testid>-reason`. */
  testId?: string;
}

/** Props for {@link OffReasonNote}. */
export interface OffReasonNoteProps {
  /**
   * The reasons, in footer order. A falsy entry (`null`, `false`, `""`,
   * `undefined`) is an action that is on, so a caller can pass
   * `[reason && { id, text: reason }]` without filtering.
   */
  reasons: ReadonlyArray<OffReason | null | false | "" | undefined>;
  /** An extra class, for a note outside a dialog footer (a field's action row). */
  className?: string;
  /** Test hook for the note itself. */
  "data-testid"?: string;
}

/**
 * The shared line that says why an action is off (#9023, #9319): the footer
 * foot-note `ConfirmDialog` draws, usable in any `Modal` footer or under an
 * action row. Each reason is one line with its own id; the off `Button` points
 * at it with `disabledReasonId`, so it is "off with a reason" (focusable,
 * inert, the line as its description) and the reason shows in one place, not
 * in a tooltip. Renders nothing while every action is on.
 *
 * ```tsx
 * const reasonId = useId();
 * const reason = password ? null : "Enter the password to connect.";
 * <OffReasonNote reasons={[reason && { id: reasonId, text: reason }]} />
 * <Button disabledReasonId={reason ? reasonId : undefined}>Connect</Button>
 * ```
 */
export function OffReasonNote({ reasons, className, "data-testid": testId }: OffReasonNoteProps) {
  const shown = reasons.filter((reason): reason is OffReason => !!reason);
  if (shown.length === 0) return null;
  return (
    <span
      className={["ui-modal__foot-note", className].filter(Boolean).join(" ")}
      data-testid={testId}
    >
      {shown.map((reason) => (
        <span
          key={reason.id}
          id={reason.id}
          className="ui-modal__off-reason"
          data-testid={reason.testId}
        >
          {reason.text}
        </span>
      ))}
    </span>
  );
}
