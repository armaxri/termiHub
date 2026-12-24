/**
 * What "Shut down agent" really does, counted and worded once (#7123).
 *
 * Shutting the agent down ends its in-process sessions and stops the tunnels
 * and services it hosts, but **background sessions keep running**: the agent's
 * `close_all` detaches daemon-backed sessions so they survive and reattach on
 * the next connect. Every open tab on the agent ends on this computer. The
 * sidebar "…" menu, the agent's context menu and Open connections all confirm
 * with {@link agentShutdownMessage} and report with {@link agentShutdownToast},
 * so the words follow the behaviour everywhere.
 *
 * The counts come from what the frontend already knows: the agent's backend
 * reports only a total of its active sessions, not which of them are
 * background sessions, so background sessions are read from the saved
 * definitions (`persistent`) and the background-session run states.
 */
import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { currentSessionView, type ProjectedSessionStatus } from "@/store/sessionBridge";
import type { AgentDefinitionInfo, AgentSessionInfo } from "@/services/api";
import type { PersistentSessionEntry } from "@/types/connection";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { TerminalTab } from "@/types/terminal";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import { readConfigString } from "@/utils/connectionConfigFields";
import { hostChoice } from "@/utils/hostChoice";
import { isServiceActive, serverServiceState, tunnelServiceState } from "@/utils/serviceState";

/** What shutting one agent down ends, stops and leaves running. */
export interface AgentShutdownImpact {
  /** Live tabs on this computer whose connection runs on the agent: they end. */
  openTabs: number;
  /** Running tunnels the agent hosts: they stop. */
  tunnels: number;
  /** Running services (file servers) the agent hosts: they stop. */
  services: number;
  /** Background sessions on the agent: they keep running and reattach later. */
  backgroundSessions: number;
}

/** Everything {@link agentShutdownImpact} reads, so it stays pure. */
export interface AgentShutdownInput {
  tabs: readonly TerminalTab[];
  /** Region status per tab id; a missing entry is a live tab. */
  tabStatus: Readonly<Record<string, { status: ProjectedSessionStatus } | undefined>>;
  /** Background-session run states, keyed `${agentId}:${definitionId}`. */
  persistentSessions: Readonly<Record<string, PersistentSessionEntry>>;
  /** The agent's saved definitions (they say which ones run in the background). */
  definitions: readonly AgentDefinitionInfo[];
  /** The sessions the agent last reported. */
  agentSessions: readonly AgentSessionInfo[];
  tunnels: readonly TunnelConfig[];
  tunnelStates: Readonly<Record<string, TunnelState>>;
  servers: readonly EmbeddedServerConfig[];
  serverStates: Readonly<Record<string, ServerState>>;
}

/** Region statuses in which a tab has already ended (same set the agent handlers use). */
const ENDED: ReadonlySet<ProjectedSessionStatus> = new Set([
  "disconnected",
  "failed",
  "authFailed",
  "sessionLost",
  "evicted",
]);

/** Background-session run states in which the session is alive on the agent. */
const RUNNING: ReadonlySet<PersistentSessionEntry["state"]> = new Set([
  "starting",
  "running",
  "attached",
]);

/** Count what shutting `agentId` down does, from a snapshot of the store. */
export function agentShutdownImpact(
  agentId: string,
  input: AgentShutdownInput
): AgentShutdownImpact {
  const openTabs = input.tabs.filter(
    (tab) =>
      tab.contentType === "terminal" &&
      readConfigString(tab.config, "agentId") === agentId &&
      !ENDED.has(input.tabStatus[tab.id]?.status as ProjectedSessionStatus)
  ).length;

  // A background session is one definition run on the agent: count it once,
  // whether the run-state map or the agent's own session list knows it.
  const prefix = `${agentId}:`;
  const background = new Set<string>();
  for (const [key, entry] of Object.entries(input.persistentSessions)) {
    if (key.startsWith(prefix) && RUNNING.has(entry.state))
      background.add(key.slice(prefix.length));
  }
  const persistentDefs = new Set(input.definitions.filter((d) => d.persistent).map((d) => d.id));
  for (const session of input.agentSessions) {
    if (session.definitionId && persistentDefs.has(session.definitionId)) {
      background.add(session.definitionId);
    }
  }

  const onAgent = (host: unknown) => {
    const choice = hostChoice(host);
    return choice.kind === "agent" && choice.agentId === agentId;
  };
  const tunnels = input.tunnels.filter(
    (t) => onAgent(t.host) && isServiceActive(tunnelServiceState(input.tunnelStates[t.id]?.status))
  ).length;
  const services = input.servers.filter(
    (s) => onAgent(s.host) && isServiceActive(serverServiceState(input.serverStates[s.id]?.status))
  ).length;

  return { openTabs, tunnels, services, backgroundSessions: background.size };
}

/** {@link agentShutdownImpact} for `agentId`, read from the live store. Non-reactive. */
export function readAgentShutdownImpact(agentId: string): AgentShutdownImpact {
  const s = useAppStore.getState();
  const agents = currentAgentsView();
  return agentShutdownImpact(agentId, {
    tabs: getAllTabsAcrossGroupTrees(),
    tabStatus: currentSessionView(),
    persistentSessions: s.persistentSessions,
    definitions: agents.agentDefinitions[agentId] ?? [],
    agentSessions: agents.agentSessions[agentId] ?? [],
    tunnels: s.tunnels,
    tunnelStates: s.tunnelStates,
    servers: s.embeddedServers,
    serverStates: s.embeddedServerStates,
  });
}

/** "1 open tab" / "2 open tabs". */
function count(n: number, one: string, other: string): string {
  return `${n} ${n === 1 ? one : other}`;
}

/** The confirm's title: "Shut down the agent on “Build Box”?". */
export function agentShutdownTitle(agentName: string): string {
  return tf("agent.shutdown.confirm.title", { agent: agentName });
}

/**
 * The confirm's body, with counts: that the agent stops on the host (#8522),
 * then which tabs end, what stops, and which background sessions keep running. Parts with nothing to count are left out.
 */
export function agentShutdownMessage(impact: AgentShutdownImpact): string {
  const parts: string[] = [];
  if (impact.openTabs > 0) {
    parts.push(
      tf(impact.openTabs === 1 ? "agent.shutdown.tabs.one" : "agent.shutdown.tabs.other", {
        tabs: count(impact.openTabs, "open tab", "open tabs"),
      })
    );
  }
  const stopping = [
    impact.tunnels > 0 ? count(impact.tunnels, "tunnel", "tunnels") : null,
    impact.services > 0 ? count(impact.services, "service", "services") : null,
  ].filter((x): x is string => x !== null);
  if (stopping.length > 0) {
    const single = stopping.length === 1 && impact.tunnels + impact.services === 1;
    parts.push(
      tf(single ? "agent.shutdown.stops.one" : "agent.shutdown.stops.other", {
        what: stopping.join(" and "),
      })
    );
  }
  if (impact.backgroundSessions > 0) {
    parts.push(
      tf(
        impact.backgroundSessions === 1
          ? "agent.shutdown.background.one"
          : "agent.shutdown.background.other",
        { count: impact.backgroundSessions }
      )
    );
  }
  // What Shut down does beyond Disconnect leads (#8522): the agent stops.
  const stops = t("agent.shutdown.stopsAgent");
  if (parts.length === 0) return `${stops} ${t("agent.shutdown.nothing")}`;
  return [stops, ...parts].join(" ");
}

/**
 * The success toast after a shutdown, or `null` when there is nothing to say
 * beyond what the row already shows (it reads "Not connected"). It names the
 * agent and says which background sessions keep running.
 */
export function agentShutdownToast(
  agentName: string,
  impact: AgentShutdownImpact
): { title: string; description: string } | null {
  if (impact.backgroundSessions === 0) return null;
  return {
    title: tf("agent.shutdown.toast.title", { agent: agentName }),
    description: tf(
      impact.backgroundSessions === 1
        ? "agent.shutdown.toast.background.one"
        : "agent.shutdown.toast.background.other",
      { count: impact.backgroundSessions }
    ),
  };
}

/**
 * Raise {@link agentShutdownToast} after a shutdown confirmed from `pending`,
 * if it has anything to say. Shared by the sidebar and Open connections.
 */
export function toastAgentShutdown(pending: {
  agentName: string;
  impact: AgentShutdownImpact;
}): void {
  const message = agentShutdownToast(pending.agentName, pending.impact);
  if (!message) return;
  // The row reads "Not connected"; nothing on screen says what kept running.
  // toast-policy: explains-outcome
  toast.success(message.title, { description: message.description });
}
