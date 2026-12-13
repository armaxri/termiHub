import { AppWindow } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";

/** Props of {@link OpenSessionMarker}. */
export interface OpenSessionMarkerProps {
  /** The agent's session id of the row. */
  sessionId: string;
}

/**
 * The icon on an "Active sessions" row whose session a live tab shows
 * (#5960). A session whose tab is disconnected is not active: it lists under
 * "Session ended" with a status dot and the word instead (#7452, #7484).
 */
export function OpenSessionMarker({ sessionId }: OpenSessionMarkerProps) {
  const label = t("agent.session.inTab");
  return (
    <span
      className="agent-node__open-marker"
      role="img"
      aria-label={label}
      title={label}
      data-testid={`agent-session-open-${sessionId}`}
    >
      <AppWindow size={ICON_SIZE.xs} aria-hidden="true" />
    </span>
  );
}
