import { failingGlyph, failureGlyph } from "./wordMark";
import "./GroupCounts.css";

/** How a problem count on a group's line is marked: as its rows' mark. */
export type GroupCountTone = "error" | "failing";

/** One count on a group's line: "1 error", "2 down", "7 of 15 running". */
export interface GroupCountPart {
  id: string;
  label: string;
  /**
   * The mark of the rows behind it: `error` leads with the failure glyph in
   * red (#8419), `failing` with the warning triangle (#8499); none without.
   */
  tone?: GroupCountTone;
}

/** Props of {@link GroupCounts}. */
export interface GroupCountsProps {
  parts: readonly GroupCountPart[];
  /** The parts are problems ("1 error", "2 down"), not how many run or are shown. */
  problem?: boolean;
  "data-testid"?: string;
}

/** The class of a group line whose counts sit beside its name (#8420). */
export const GROUP_LINE_CLASS = "sidebar-group-line";

/**
 * The counts on a group's line (#8501), one implementation for every list
 * whose line says what is wrong in it: Services' groups and Network tools'
 * Monitors (#9344). Whole parts only: where the line is too narrow, the parts
 * that do not fit drop out whole, from the end (the chips above and the line's
 * tooltip still say them); none is ever cut mid-word.
 */
export function GroupCounts({ parts, problem = false, ...rest }: GroupCountsProps) {
  return (
    <span className="sidebar-group-count" data-testid={rest["data-testid"]}>
      {/* An empty first item: a part that does not fit wraps out of sight. */}
      <span className="sidebar-group-count__lead" aria-hidden="true" />
      {parts.map(({ id, label, tone }, index) => (
        <span
          key={id}
          className={[
            "sidebar-group-count__part",
            problem && "sidebar-group-count__problem",
            problem && tone && `sidebar-group-count__problem--${tone}`,
          ]
            .filter(Boolean)
            .join(" ")}
          data-count-id={id}
        >
          {index > 0 && <span className="sidebar-group-count__sep">{" · "}</span>}
          {/* The failure glyph its rows draw, decorative beside its words (#8419). */}
          {problem && tone === "error" && failureGlyph("sidebar-group-count__glyph")}
          {/* Its rows' warning triangle, for ones that run but fail (#8499). */}
          {problem && tone === "failing" && failingGlyph("sidebar-group-count__glyph")}
          {label}
        </span>
      ))}
    </span>
  );
}
