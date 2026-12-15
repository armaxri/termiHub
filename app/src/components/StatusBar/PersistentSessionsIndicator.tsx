import { useMemo } from "react";
import { Infinity as InfinityIcon } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useExitedPersistentConnections } from "@/components/Terminal/processExitedTabs";
import { Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { StatusBarCount } from "./StatusBarLabel";
import { backgroundSessionNames } from "./backgroundSessionNames";
import { useConnectionsInView } from "./useConnectionsInView";

/**
 * Background persistent-session count in the status bar (#1882).
 *
 * Counts the persistent connections whose background process is currently
 * running — state `running` or `attached`, matching the sidebar's
 * `isPersistentRunning` classification (ConnectionList / AgentNode). Both
 * desktop-local and agent-hosted persistent sessions share the store's
 * `persistentSessions` map, so a single count covers every background session.
 *
 * A session whose tab shows its process exited is left out (#7495), from the
 * same state as the tab's "Process exited" mark.
 *
 * A session with a tab in view is left out too (#7558): the front tab of a
 * pane, the zoomed tab, or a tab another window shows. When every session is
 * in view the chip disappears.
 *
 * It reads "1 background session" (#7498). The tooltip lists the sessions by name. Clicking opens the Connections sidebar
 * where they can be attached or stopped. Renders nothing when none runs out of view,
 * keeping the bar uncluttered.
 */
export function PersistentSessionsIndicator() {
  const persistentSessions = useAppStore((s) => s.persistentSessions);
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const { connections } = useProjectedConnections();
  const { agentDefinitions } = useProjectedAgents();

  // A session whose process exited runs no more, whatever its entry says
  // (#7495): its tab shows "Process exited", so the count leaves it out.
  const exited = useExitedPersistentConnections();
  const inView = useConnectionsInView(persistentSessions);
  const running = useMemo(
    () =>
      Object.values(persistentSessions)
        .filter(
          (entry) =>
            (entry.state === "running" || entry.state === "attached") &&
            !exited.has(entry.connectionId) &&
            !inView.has(entry.connectionId)
        )
        .map((entry) => entry.connectionId),
    [persistentSessions, exited, inView]
  );
  const names = useMemo(
    () => backgroundSessionNames(running, connections, agentDefinitions),
    [running, connections, agentDefinitions]
  );

  const runningCount = running.length;
  if (runningCount === 0) return null;

  const sessionsLabel =
    runningCount === 1
      ? t("statusBar.background.label.one")
      : tf("statusBar.background.label.other", { count: runningCount });
  const text =
    runningCount === 1
      ? t("statusBar.background.text.one")
      : tf("statusBar.background.text.other", { count: runningCount });

  return (
    <Tooltip
      content={
        <>
          <div>{sessionsLabel}</div>
          {names.length > 0 && (
            <ul className="status-bar__tooltip-list" data-testid="persistent-sessions-names">
              {names.map((name, index) => (
                <li key={`${index}-${name}`}>{name}</li>
              ))}
            </ul>
          )}
        </>
      }
      side="top"
    >
      <button
        className="status-bar__item status-bar__item--interactive status-bar__item--with-icon"
        aria-label={sessionsLabel}
        data-testid="persistent-sessions-indicator"
        onClick={() => setSidebarView("connections")}
      >
        <InfinityIcon size={ICON_SIZE.xs} />
        {/* The count says what it counts in the bar too, like "1 agent" (#7473). */}
        <StatusBarCount text={text} />
      </button>
    </Tooltip>
  );
}
