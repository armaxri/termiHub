import { failingGlyph, failureGlyph } from "@/components/Sidebar/wordMark";

interface GroupCountsProps {
  parts: readonly { id: string; label: string }[];
  /** The parts are problems ("1 error"), not how many run or are shown. */
  problem?: boolean;
}

/**
 * The counts on a group's line (#8501): whole parts only. Where the line is
 * too narrow, the parts that do not fit drop out whole, from the end (the chips
 * above and the line's tooltip still say them); none is ever cut mid-word.
 */
export function GroupCounts({ parts, problem = false }: GroupCountsProps) {
  return (
    <span className="services-sidebar__group-count">
      {/* An empty first item: a part that does not fit wraps out of sight. */}
      <span className="services-sidebar__count-lead" aria-hidden="true" />
      {parts.map(({ id, label }, index) => (
        <span
          key={id}
          className={[
            "services-sidebar__count-part",
            problem && `services-sidebar__problem services-sidebar__problem--${id}`,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {index > 0 && <span className="services-sidebar__count-sep">{" · "}</span>}
          {/* The failure glyph its rows draw, decorative beside its words (#8419). */}
          {id === "error" && failureGlyph("services-sidebar__problem-dot")}
          {/* Its rows' warning triangle, for one that runs but fails (#8499). */}
          {id === "failing" && failingGlyph("services-sidebar__problem-dot")}
          {label}
        </span>
      ))}
    </span>
  );
}
