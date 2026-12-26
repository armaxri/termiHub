/**
 * How an agent row presents its connection state (#5621), and the local
 * failure tracking that decides between "Not connected" and "Connection
 * failed".
 */
import type { StatusTone } from "@/components/ui";
import type { AgentSetupPhase } from "@/store/agentSetupStatus";
import { connectionStateLabel } from "@/utils/statusLabel";
import { connectionStateWord } from "@/utils/connectionStateCopy";

/** A live agent session's status as a marker word (`exited` → `Exited`). */
export function agentSessionStatusLabel(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

/** How an agent row presents its connection state (#5621). */
export interface AgentRowPresentation {
  /** Dot tone from the shared `--state-*` palette. */
  tone: StatusTone;
  /** Non-colour state word for the dot's accessible name and tooltip. */
  label: string;
  /**
   * The inline header action a not-connected agent offers, if any.
   * `installing` is no action but the "Installing…" marker (#5906).
   */
  action: "connect" | "reconnect" | "setup" | "installing" | null;
}

/**
 * Presentation of an agent row's connection state. A connected / (re)connecting
 * agent uses its live tone. A not-connected agent is **neutral** ("Not
 * connected", grey dot, "Connect") unless something actually went wrong —
 * `failed` (a stored `lastError`, a failed connect attempt, or an unexpected
 * drop) — and only then reads as the red "Connection failed" with "Reconnect"
 * (the one connection-state wording, #6159).
 * An agent whose host has no termiHub agent yet (`notInstalled`) is an
 * expected first-run state, not a failure (#5851): neutral, "Agent not
 * installed", with "Set up agent" as its action.
 * While a setup installs the agent (`setupPhase`), the row reads "Installing…";
 * once it succeeded, the neutral "Not connected" + "Connect", whatever the
 * connect that offered the setup left behind (#5906). A setup whose outcome
 * could not be checked (#5992) reads as neither installed nor failed: neutral,
 * "Setup outcome unknown", with the action the row offered before the setup.
 * A setup that failed reads red, "Setup failed", with "Set up agent" (#9168).
 * Any unknown state is treated as not connected.
 */
export function agentRowPresentation(
  connectionState: string,
  failed: boolean,
  notInstalled = false,
  setupPhase?: AgentSetupPhase
): AgentRowPresentation {
  if (connectionState === "connected") {
    return { tone: "connected", label: connectionStateLabel("connected"), action: null };
  }
  if (connectionState === "connecting" || connectionState === "reconnecting") {
    return { tone: "connecting", label: connectionStateLabel(connectionState), action: null };
  }
  if (setupPhase === "installing") {
    return { tone: "connecting", label: "Installing…", action: "installing" };
  }
  if (setupPhase === "failed") {
    // A failed setup stays on the row until the user acts (#9168).
    return { tone: "disconnected", label: "Setup failed", action: "setup" };
  }
  if (setupPhase === "installed") {
    return { tone: "disabled", label: connectionStateWord("notConnected"), action: "connect" };
  }
  if (setupPhase === "unknown") {
    const action = notInstalled ? "setup" : failed ? "reconnect" : "connect";
    return { tone: "disabled", label: "Setup outcome unknown", action };
  }
  if (notInstalled) {
    return { tone: "disabled", label: "Agent not installed", action: "setup" };
  }
  return failed
    ? { tone: "disconnected", label: connectionStateLabel("disconnected"), action: "reconnect" }
    : { tone: "disabled", label: connectionStateWord("notConnected"), action: "connect" };
}

/**
 * Local failure tracking for an agent row (#5621): `prev` is the last seen
 * `connectionState`, `failed` marks a failed connect attempt or an unexpected
 * drop, and `userEnded` marks a disconnect / shutdown / cancel the user asked
 * for, so the `disconnected` that follows is not mistaken for a drop.
 */
export interface AgentRowFailureState {
  prev: string;
  failed: boolean;
  userEnded: boolean;
  /** The last connect found no agent on the host (#5851). */
  notInstalled: boolean;
}

/** The next {@link AgentRowFailureState} once `connectionState` changes. */
export function nextAgentRowFailureState(
  state: AgentRowFailureState,
  connectionState: string
): AgentRowFailureState {
  if (connectionState === "connected") {
    return { prev: connectionState, failed: false, userEnded: false, notInstalled: false };
  }
  const dropped =
    connectionState === "disconnected" &&
    (state.prev === "connected" || state.prev === "reconnecting") &&
    !state.userEnded;
  return {
    ...state,
    prev: connectionState,
    failed: state.failed || dropped,
    // The user's intent covers exactly the transition it caused.
    userEnded: connectionState === "disconnected" ? false : state.userEnded,
  };
}
