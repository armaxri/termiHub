import { CheckCircle2, type LucideIcon, type LucideProps } from "lucide-react";
import type { StatusTone } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/**
 * The glyph of how a run, or a scheduled time at which nothing ran, ended, by
 * its tone (#6214, #8585): the check for completed, the failure octagon for
 * failed, the warning triangle for a run that wants a look (completed with
 * failed steps, missed, skipped) and the stop square for a stopped run. Its
 * shape differs, not only its colour (WCAG 1.4.1).
 */
export function runOutcomeGlyph(tone: StatusTone): LucideIcon {
  switch (tone) {
    case "success":
      return CheckCircle2;
    case "error":
      return MEANING_ICONS.failure;
    case "warning":
      return MEANING_ICONS.warning;
    default:
      return MEANING_ICONS.stop;
  }
}

/** Props of a {@link RunOutcomeIcon}. */
export interface RunOutcomeIconProps extends Omit<LucideProps, "ref"> {
  /** How it ended, as the row's tone; it picks the glyph and its colour. */
  tone: StatusTone;
}

/**
 * The one outcome mark of the History (#8585): a run row, a missed schedule's
 * row and the closed History's "Last: …" line all draw it, so an outcome looks
 * the same in a summary as on its row. Hidden from assistive tech unless the
 * caller names it; the outcome is said in words beside it.
 */
export function RunOutcomeIcon({ tone, ...rest }: RunOutcomeIconProps) {
  const Glyph = runOutcomeGlyph(tone);
  return (
    <Glyph
      size={ICON_SIZE.xs}
      aria-hidden={rest["aria-label"] ? undefined : true}
      className="automation-history__outcome-icon"
      data-tone={tone}
      {...rest}
    />
  );
}
