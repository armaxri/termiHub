import type { ConnectStage as BackendStage } from "@/types/generated/ConnectStage";
import type { ConnectStage as StepperStage } from "@/components/ui/ConnectProgress";

/**
 * Connect-stage model for the shared connect overlay (#5068): which steps each
 * connection type goes through, how they are labelled, and how a backend
 * `connect-progress` report (or the frontend's own agent / local knowledge)
 * maps onto the stepper.
 */

/** A step id: a backend {@link BackendStage} or a frontend-only step. */
export type StepId = BackendStage | "agent" | "start";

/** Stepper labels, in display language. */
const LABELS: Record<StepId, string> = {
  resolve: "Resolve",
  connect: "Connect",
  hostKey: "Host key",
  authenticate: "Authenticate",
  shell: "Shell",
  openPort: "Open port",
  session: "Session",
  pullImage: "Pull image",
  agent: "Agent",
  start: "Start session",
};

/** The display label of one step (e.g. `"Authenticate"`). */
export function stepLabel(id: StepId): string {
  return LABELS[id];
}

/**
 * The ordered steps a connect of `sessionType` goes through. `reported` is the
 * stage the backend last reported, for types whose steps depend on it.
 */
export function stepsFor(sessionType: string, viaAgent = false, reported?: StepId): StepId[] {
  if (viaAgent) return ["agent", "start"];
  switch (sessionType) {
    case "ssh":
      return ["resolve", "connect", "hostKey", "authenticate", "shell"];
    case "telnet":
      return ["resolve", "connect", "session"];
    case "serial":
      return ["openPort", "session"];
    case "docker":
      // A new container whose image is not cached pulls it first (#6994). The
      // pull shows only when the backend reports that it runs; a cached image
      // or an existing container keeps the single step.
      return reported === "pullImage" || reported === "session"
        ? ["pullImage", "session"]
        : ["start"];
    default:
      // Local shells, WSL and plugin types report no stages: one short
      // step that is active until the session is up.
      return ["start"];
  }
}

/**
 * Build the stepper for `steps` with `current` reached. Steps before it are
 * done, `current` is active (or failed when `failed`), later ones pending. An
 * unknown / absent `current` makes the first step the active one.
 */
export function buildStages(
  steps: StepId[],
  current: StepId | undefined,
  failed = false
): StepperStage[] {
  const at = Math.max(0, current ? steps.indexOf(current) : 0);
  return steps.map((id, i) => ({
    id,
    label: LABELS[id],
    state: i < at ? "done" : i > at ? "pending" : failed ? "failed" : "active",
  }));
}

/** Display label for a connection type. */
export function connectTypeLabel(sessionType: string): string {
  switch (sessionType) {
    case "ssh":
      return "SSH";
    case "telnet":
      return "Telnet";
    case "serial":
      return "Serial";
    case "local":
      return "Local shell";
    case "wsl":
      return "WSL";
    case "docker":
      return "Docker";
    case "rdp":
      return "RDP";
    case "vnc":
      return "VNC";
    case "sftp":
      return "SFTP";
    case "ftp":
      return "FTP";
    case "":
      return "Terminal";
    default:
      return sessionType.charAt(0).toUpperCase() + sessionType.slice(1);
  }
}

/** The tab id a `connectId` (`${tabId}:${retryCount}`) belongs to. */
export function tabIdFromConnectId(connectId: string): string | null {
  const cut = connectId.lastIndexOf(":");
  return cut > 0 ? connectId.slice(0, cut) : null;
}

/** What a connection's config says about where it connects to. */
export interface ConnectTarget {
  /** Host / port path, when the config has one. */
  target?: string;
  /** Extra chips: port, baud rate, jump host. */
  details: string[];
}

/** Read the target and detail chips from a connection's `config` object. */
export function connectTargetOf(sessionType: string, config: unknown): ConnectTarget {
  const c = (config ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof c[k] === "string" && c[k] !== "" ? (c[k] as string) : "");
  const num = (k: string) =>
    typeof c[k] === "number" || (typeof c[k] === "string" && c[k] !== "") ? String(c[k]) : "";
  switch (sessionType) {
    case "ssh":
    case "telnet": {
      const details: string[] = [];
      if (num("port")) details.push(`port ${num("port")}`);
      const hops = (Array.isArray(c.proxyJump) ? c.proxyJump : c.jumpHosts) as
        | Array<{ host?: string }>
        | undefined;
      const firstHop = Array.isArray(hops) ? hops[0]?.host?.trim() : undefined;
      if (sessionType === "ssh" && firstHop) {
        details.push(
          hops && hops.length > 1 ? `via ${firstHop} +${hops.length - 1}` : `via ${firstHop}`
        );
      }
      return { target: str("host") || undefined, details };
    }
    case "serial":
      return {
        target: str("port") || undefined,
        details: num("baudRate") ? [`${num("baudRate")} baud`] : [],
      };
    default:
      return { details: [] };
  }
}

/** Connect-overlay props derived from a tab's connection config. */
export interface ConnectOverlayIdentity extends ConnectTarget {
  /** The effective type (the inner type of an agent session). */
  sessionType: string;
  /** The session runs on a remote agent. */
  viaAgent: boolean;
  /** The agent an agent session runs on (#6878), when its config names it. */
  agentId?: string;
  /**
   * The SSH key path an SSH connection signs in with, when set — named in
   * the re-encrypt command of an unusable-key failure (#6589).
   */
  keyPath?: string;
  /**
   * The existing container a Docker connection attaches to, when set — named
   * in the hint of a missing-container failure (#6631).
   */
  containerName?: string;
  /**
   * A Docker connection's container runtime setting (`docker`, `podman` or
   * `auto`), named in the heading and hint of an unreachable runtime (#6993).
   */
  containerRuntime?: string;
  /**
   * The shell program a local connection starts, when it names one — the
   * custom path for a custom shell — so a shell that cannot start is named
   * in its hint (#6749). Absent: the default shell.
   */
  shellProgram?: string;
  /**
   * The program a Docker connection's Shell setting names, so a shell the
   * image lacks is named when it exits at once (#8753). Absent: Auto.
   */
  containerShell?: string;
  /**
   * The distribution a WSL connection starts, so a missing one is named in
   * its hint (#6991).
   */
  distribution?: string;
  /**
   * The port a serial connection opens, offered alternatives for when it is
   * not found (#6932): a direct one's, or an agent-hosted one's (#6956).
   */
  serialPort?: string;
  /** The agent hosting a serial session, whose host's ports are offered (#6956). */
  serialAgentId?: string;
}

/** A non-blank string setting, or `undefined`. */
function textSetting(inner: Record<string, unknown>, key: string): string | undefined {
  const value = inner[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The shell a local connection's settings name, if any (#6749). */
function localShellProgram(inner: Record<string, unknown>): string | undefined {
  const text = (key: string) =>
    typeof inner[key] === "string" && (inner[key] as string).trim() !== ""
      ? (inner[key] as string).trim()
      : undefined;
  const shell = text("shell") ?? text("shellType");
  return shell === "custom" ? text("customShellPath") : shell;
}

/** Derive the connect overlay's type / target / chips from a tab's config. */
export function connectOverlayIdentity(config: {
  type: string;
  config?: unknown;
}): ConnectOverlayIdentity {
  const viaAgent = config.type === "remote-session";
  const inner = (config.config ?? {}) as Record<string, unknown>;
  const sessionType = viaAgent
    ? typeof inner.sessionType === "string"
      ? inner.sessionType
      : ""
    : config.type;
  const keyPath =
    sessionType === "ssh" && typeof inner.keyPath === "string" && inner.keyPath.trim() !== ""
      ? inner.keyPath
      : undefined;
  const containerName =
    sessionType === "docker" &&
    inner.containerMode === "existing" &&
    typeof inner.existingContainer === "string" &&
    inner.existingContainer.trim() !== ""
      ? inner.existingContainer.trim()
      : undefined;
  const containerRuntime =
    sessionType === "docker"
      ? typeof inner.runtime === "string" && inner.runtime.trim() !== ""
        ? inner.runtime.trim()
        : "auto"
      : undefined;
  const shellProgram = sessionType === "local" ? localShellProgram(inner) : undefined;
  const containerShell = sessionType === "docker" ? textSetting(inner, "shell")?.trim() : undefined;
  const agentId =
    viaAgent && typeof inner.agentId === "string" && inner.agentId !== ""
      ? inner.agentId
      : undefined;
  const distribution =
    sessionType === "wsl" &&
    typeof inner.distribution === "string" &&
    inner.distribution.trim() !== ""
      ? inner.distribution.trim()
      : undefined;
  // An ad-hoc agent session names its port `serialPort` (#6956).
  const serialPort =
    sessionType !== "serial"
      ? undefined
      : viaAgent
        ? (textSetting(inner, "port") ?? textSetting(inner, "serialPort"))
        : textSetting(inner, "port");
  const serialAgentId =
    serialPort !== undefined && viaAgent ? textSetting(inner, "agentId") : undefined;
  return {
    sessionType,
    viaAgent,
    ...(agentId ? { agentId } : {}),
    ...connectTargetOf(sessionType, config.config),
    ...(keyPath ? { keyPath } : {}),
    ...(containerName ? { containerName } : {}),
    ...(containerRuntime ? { containerRuntime } : {}),
    ...(shellProgram ? { shellProgram } : {}),
    ...(containerShell ? { containerShell } : {}),
    ...(distribution ? { distribution } : {}),
    ...(serialPort ? { serialPort } : {}),
    ...(serialAgentId ? { serialAgentId } : {}),
  };
}
