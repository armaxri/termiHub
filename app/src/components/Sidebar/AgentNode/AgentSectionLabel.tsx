import type { ReactNode } from "react";
import type { SessionEndKind } from "@/components/Terminal/dropCopy";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { isCalmSessionEnd, sessionEndMarkIcon } from "@/components/Terminal/tabStatusIcons";

/** Props of {@link AgentSectionLabel}. */
export interface AgentSectionLabelProps {
  children: ReactNode;
  /**
   * How the group's rows ended, when they all ended the same way (#8279):
   * drawn with the mark their tabs draw for that cause; omitted for groups
   * whose rows differ or did not end (#8057).
   */
  endKind?: SessionEndKind;
  testId?: string;
}

/**
 * A sub-header under an expanded agent: "Active sessions", "Session ended"
 * and "Saved connections" draw through this one header, so they look alike
 * (#8057). Only a group whose rows share one kind of end carries an icon, and
 * that icon is the tabs' mark for the cause (#8279), never an unrelated one:
 * the unplug only when the user disconnected every row.
 */
export function AgentSectionLabel({ children, endKind, testId }: AgentSectionLabelProps) {
  const Icon = endKind ? sessionEndMarkIcon(endKind) : null;
  return (
    <div className="agent-node__section-label" data-testid={testId}>
      {Icon && endKind && (
        <Icon
          size={ICON_SIZE.xs}
          aria-hidden="true"
          className={
            isCalmSessionEnd(endKind) ? undefined : "agent-node__section-label-icon--warning"
          }
        />
      )}
      {children}
    </div>
  );
}
