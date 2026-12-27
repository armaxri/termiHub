import type React from "react";
import {
  GROUP_LINE_CLASS,
  GroupCounts,
  type GroupCountPart,
} from "@/components/Sidebar/GroupCounts";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import { rowClassName } from "@/components/ui";
import { t } from "@/i18n/catalog";
import { serviceProblems, serviceRunningLabel } from "@/utils/serviceModel";
import type { GroupRow } from "@/utils/serviceRows";
import { matchCountLabel } from "@/utils/searchHighlight";
import { GROUP_LABEL } from "./useServiceEntries";

interface GroupHeaderProps {
  row: GroupRow;
  onToggle: () => void;
  /**
   * The counts above the list say how many of this group run: it holds every
   * service, so the line does not say it twice.
   */
  countsAbove?: boolean;
  rowRef: (el: HTMLElement | null) => void;
  rowProps: React.HTMLAttributes<HTMLElement>;
}

/** A group's problem count, marked as its rows are: errors red, failing amber. */
function problemPart({ id, label }: { id: string; label: string }): GroupCountPart {
  if (id === "error" || id === "failing") return { id, label, tone: id };
  return { id, label };
}

/** How many problems the line of a group names; the rest is in its tooltip. */
const NAMED_PROBLEMS = 2;

/**
 * The line of a group: its name, and what is wrong in it, also while it is
 * closed (#6076). How many run is said when nothing is wrong, else in the tooltip;
 * not when the counts above the list already say it for the same services.
 */
export function GroupHeader({
  row,
  onToggle,
  countsAbove = false,
  rowRef,
  rowProps,
}: GroupHeaderProps) {
  const running = serviceRunningLabel(row.models);
  const problems = serviceProblems(row.models);
  const testId = `service-group-${row.kind === "tunnel" ? "tunnels" : "file-servers"}`;
  return (
    <SidebarSectionHeader
      title={t(GROUP_LABEL[row.kind])}
      hint={[running, ...problems.map(({ label }) => label)].join(" · ")}
      collapse={{
        expanded: row.open,
        onToggle,
        controls: `services-group-${row.kind}`,
        testId,
      }}
      treeItem={{ ref: rowRef, props: rowProps }}
      className={`${rowClassName()} ${GROUP_LINE_CLASS} services-sidebar__group`}
      actions={
        row.shown !== undefined ? (
          <GroupCounts
            parts={[
              {
                id: "shown",
                // The one search count (#8578), per group while searching.
                label: matchCountLabel(row.shown),
              },
            ]}
          />
        ) : problems.length === 0 || countsAbove ? (
          // The counts above say it all, once (#6320, #6326).
          <GroupCounts parts={countsAbove ? [] : [{ id: "running", label: running }]} />
        ) : (
          <GroupCounts parts={problems.slice(0, NAMED_PROBLEMS).map(problemPart)} problem />
        )
      }
    />
  );
}
