import type { ReactNode } from "react";
import type { TabStatus } from "@/utils/tabStatus";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { STATUS_ICON } from "@/components/Terminal/tabStatusIcons";

/** Props of {@link AgentSectionLabel}. */
export interface AgentSectionLabelProps {
  children: ReactNode;
  /**
   * The session state the group's rows share, drawn with the tab's own
   * status glyph; omitted for groups whose rows differ (#8057).
   */
  status?: TabStatus;
  testId?: string;
}

/**
 * A sub-header under an expanded agent: "Active sessions", "Session ended"
 * and "Saved connections" draw through this one header, so they look alike
 * (#8057). Only a group whose rows share one ended state carries an icon, and
 * that icon is the tab's status glyph for the state, never an unrelated one.
 */
export function AgentSectionLabel({ children, status, testId }: AgentSectionLabelProps) {
  const Icon = status ? STATUS_ICON[status] : null;
  return (
    <div className="agent-node__section-label" data-testid={testId}>
      {Icon && <Icon size={ICON_SIZE.xs} aria-hidden="true" />}
      {children}
    </div>
  );
}
