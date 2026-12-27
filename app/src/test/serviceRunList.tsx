import type React from "react";
import {
  ServiceRowRunsContext,
  useServiceRowRuns,
} from "@/components/ServiceListItem/serviceRowRun";
import { handleTreeRowActionKey } from "@/utils/treeRowKeys";

/** Props of {@link ServiceRunList}. */
export interface ServiceRunListProps {
  /** The row's key, `serviceItemKey(kind, id)`. */
  rowKey: string;
  children: React.ReactNode;
}

/**
 * The list around one service row in a test, wired as `ServicesSidebar` wires
 * it (#9580): Space on the row runs the run control the row registers,
 * through the shared row keys (`handleTreeRowActionKey`'s `onRun`).
 */
export function ServiceRunList({ rowKey, children }: ServiceRunListProps) {
  const runs = useServiceRowRuns();
  return (
    <ServiceRowRunsContext.Provider value={runs}>
      <div
        role="tree"
        onKeyDown={(e) =>
          handleTreeRowActionKey(
            e,
            { onRun: runs.has(rowKey) ? () => runs.run(rowKey) : undefined },
            e.target as HTMLElement
          )
        }
      >
        {children}
      </div>
    </ServiceRowRunsContext.Provider>
  );
}
