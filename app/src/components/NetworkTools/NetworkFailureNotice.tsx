import type { HTMLAttributes, ReactNode, Ref } from "react";
import { PaneNotice } from "@/components/ui";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

/** Props for {@link NetworkFailureNotice}. */
export interface NetworkFailureNoticeProps extends Omit<HTMLAttributes<HTMLDivElement>, "role"> {
  /** What failed, in a few words. */
  heading: ReactNode;
  /** The body: one sentence, the raw text, a "Details" disclosure. */
  children?: ReactNode;
  /** At most one next step. */
  actions?: ReactNode;
  /** A limit rather than a failure (a missing permission): the toned warning triangle. */
  warning?: boolean;
  /** The root's ref (the notice marks the field a rejected value belongs to). */
  rootRef?: Ref<HTMLDivElement>;
  /** The root's test id. */
  "data-testid"?: string;
}

/**
 * Every network failure's one look (#8338, #8348): the shared inline
 * `PaneNotice` with the toned failure octagon (the warning triangle for a
 * permission limit), a heading and the body under it, announced as an alert.
 * A tool's run failure (`NetworkToolError`), the HTTP monitor's error, a past
 * run's error and the unknown-tool fallback all render through it.
 */
export function NetworkFailureNotice({
  heading,
  children,
  actions,
  warning = false,
  rootRef,
  className,
  ...rest
}: NetworkFailureNoticeProps) {
  return (
    <div
      {...rest}
      ref={rootRef}
      className={className ? `network-error ${className}` : "network-error"}
      role="alert"
    >
      <PaneNotice
        placement="inline"
        tone={warning ? "warning" : "error"}
        icon={
          warning ? (
            <MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} data-icon="warning" />
          ) : (
            <MEANING_ICONS.failure className={MEANING_TONE_CLASS.failure} data-icon="failure" />
          )
        }
        heading={<span className="network-error__heading">{heading}</span>}
        actions={actions}
      >
        {children}
      </PaneNotice>
    </div>
  );
}
