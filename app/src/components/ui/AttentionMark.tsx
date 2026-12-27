import React from "react";
import type { AttentionTone } from "@/utils/attention";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ICON_SIZE } from "./iconSize";
import "./ui.css";

/**
 * The glyph each attention tone draws (#9495): a failure is the crossed
 * octagon (`MEANING_ICONS.failure`), something offered or waiting is the
 * warning triangle (`MEANING_ICONS.warning`). Two outlines, so the two tones
 * never differ by colour alone (WCAG 1.4.1).
 */
export const ATTENTION_MEANING = {
  error: "failure",
  notice: "warning",
} as const satisfies Record<AttentionTone, "failure" | "warning">;

/** Props for {@link AttentionMark}. */
export interface AttentionMarkProps {
  /** `error` (red octagon): something failed. `notice` (amber triangle): it waits or is offered. */
  tone: AttentionTone;
  /**
   * The mark's accessible name ("Update available"). Omit it when the text or
   * the control's name beside the mark already says the state: the mark is
   * then hidden from assistive technology.
   */
  label?: string;
  /**
   * Draw the glyph in the surrounding text colour, for a mark that sits on a
   * fill of its tone (the activity bar's count badge). Its shape still says
   * the tone.
   */
  onFill?: boolean;
  /** Glyph size in px. Defaults to `ICON_SIZE.xs` (12). */
  size?: number;
  /** Extra class for layout at the call site (margin, position). */
  className?: string;
  /** Test hook forwarded to the glyph. */
  testId?: string;
}

/**
 * The one "needs attention" mark of the status bar and the activity bar
 * (#9495). Every status-bar chip that marks attention (Services, Agents,
 * Plugins, Update, Monitoring attention, Credential store, Schedules), the
 * activity bar's count badges and the gear's update mark draw it, so a failure
 * and a waiting item differ by shape as well as colour:
 *
 * ```tsx
 * <AttentionMark tone="error" className="status-bar__attention-dot" />
 * <AttentionMark tone="notice" label="Update available" />
 * ```
 *
 * The rendered `<svg>` carries `attention-mark attention-mark--<tone>`,
 * `data-tone` and `data-icon` (`failure` or `warning`) for tests and styles.
 * `attentionMark.guard.test.ts` fails when a bar draws attention another way
 * (a `StatusDot`, a hand-placed failure or warning glyph).
 */
export function AttentionMark({
  tone,
  label,
  onFill = false,
  size = ICON_SIZE.xs,
  className,
  testId,
}: AttentionMarkProps): React.ReactElement {
  const meaning = ATTENTION_MEANING[tone];
  const Glyph = MEANING_ICONS[meaning];
  const classes = [
    "attention-mark",
    `attention-mark--${tone}`,
    onFill ? "attention-mark--on-fill" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Glyph
      size={size}
      className={classes}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-tone={tone}
      data-icon={meaning}
      data-testid={testId}
    />
  );
}
