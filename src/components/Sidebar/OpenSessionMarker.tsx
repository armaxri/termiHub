import { AppWindow, Unplug } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";

/** Props of {@link OpenSessionMarker}. */
export interface OpenSessionMarkerProps {
  /** The agent's session id of the row. */
  sessionId: string;
  /** Whether the tab showing the session is disconnected (#7452). */
  disconnected: boolean;
}

/**
 * The icon on an "Active sessions" row whose session an open tab shows
 * (#5960). When that tab is disconnected — an agent Disconnect ended it while
 * the agent runs the session on — it says so (#7452), so the row and the tab
 * agree; the tab's Reconnect resumes the session.
 */
export function OpenSessionMarker({ sessionId, disconnected }: OpenSessionMarkerProps) {
  const label = disconnected ? t("agent.session.inDisconnectedTab") : t("agent.session.inTab");
  const Icon = disconnected ? Unplug : AppWindow;
  return (
    <span
      className="agent-node__open-marker"
      role="img"
      aria-label={label}
      title={label}
      data-testid={`agent-session-open-${sessionId}`}
      data-disconnected={disconnected ? "true" : undefined}
    >
      <Icon size={ICON_SIZE.xs} aria-hidden="true" />
    </span>
  );
}
