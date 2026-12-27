import type { ConnectStage as BackendStage } from "@/types/generated/ConnectStage";
import type { ConnectStage as StepperStage } from "@/components/ui/ConnectProgress";
import { localShellDisplayName } from "@/utils/shellLabels";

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
 * Whether a resting connect (failed, timed out or aborted) shows its stepper:
 * only when there are two or more steps and the one it stopped at is known.
 * A single step ("Start session" for a local shell, WSL, a plugin or a
 * cached-image Docker container) says nothing the heading has not, and would
 * repeat the failure icon (#9663). While connecting, the one-step row stays:
 * there it shows that something is happening.
 */
export function showsRestingStepper(steps: StepId[], failedAt: StepId | undefined): boolean {
  return steps.length >= 2 && failedAt !== undefined && steps.includes(failedAt);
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

/**
 * The display name of a connection type: the backend's `display_name` (the
 * name the editor's type picker shows), so a type reads the same everywhere
 * (#8755). `connectStages.test.ts` fails when the two drift apart.
 *
 * A Docker connection names the runtime it runs on (`containerRuntime`, its
 * Runtime setting): "Podman" for Podman, else "Docker" — Auto detects Docker
 * first, and the type is called Docker.
 */
export function connectTypeLabel(sessionType: string, containerRuntime?: string): string {
  switch (sessionType) {
    case "ssh":
      return "SSH";
    case "telnet":
      return "Telnet";
    case "serial":
      return "Serial port";
    case "local":
      return "Local shell";
    case "wsl":
      return "WSL";
    case "docker":
      return containerRuntime?.trim() === "podman" ? "Podman" : "Docker";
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
  /**
   * What the session runs on: a host, a port path, a container (or its
   * image), a WSL distribution or a local shell — when the config names one.
   */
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
    case "docker": {
      // The container it attaches to, the Compose service, or the image a new
      // container starts from — as the editor's Mode setting says (#8755).
      const mode = str("containerMode");
      const target =
        mode === "existing"
          ? str("existingContainer")
          : mode === "compose"
            ? str("composeService")
            : str("image");
      return { target: target.trim() || undefined, details: [] };
    }
    case "wsl":
      return { target: str("distribution").trim() || undefined, details: [] };
    case "local":
      // The shell it starts, named as in the tab and the status bar. No Shell
      // setting means the default shell, which the tab title already names.
      return {
        target:
          str("shell").trim() || str("shellType").trim() ? localShellDisplayName(c) : undefined,
        details: [],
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
   * The Compose service (`project/service`) a Docker connection attaches to,
   * when set — named in the heading and hint of a stopped service, which the
   * failure screen offers to start (#9503).
   */
  composeService?: string;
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
   * The user a WSL or Docker shell is set to run as, so a user the target
   * does not have is named in its hint (#9507). Absent: the default user.
   */
  shellUser?: string;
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
  const composeService =
    sessionType === "docker" && inner.containerMode === "compose"
      ? textSetting(inner, "composeService")?.trim()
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
  const shellUser =
    sessionType === "wsl" || sessionType === "docker"
      ? textSetting(inner, "user")?.trim()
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
    ...(composeService ? { composeService } : {}),
    ...(containerRuntime ? { containerRuntime } : {}),
    ...(shellProgram ? { shellProgram } : {}),
    ...(containerShell ? { containerShell } : {}),
    ...(distribution ? { distribution } : {}),
    ...(shellUser ? { shellUser } : {}),
    ...(serialPort ? { serialPort } : {}),
    ...(serialAgentId ? { serialAgentId } : {}),
  };
}
