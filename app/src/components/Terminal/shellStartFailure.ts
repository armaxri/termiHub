/**
 * A shell that exits right after it starts never started (#8753).
 *
 * A Docker / Podman Shell set to a program the image lacks, a WSL distribution
 * whose default shell is broken or a local shell script that fails all spawn,
 * then exit at once with "command not found" (127) or "cannot execute" (126).
 * Restart runs the same command and fails the same way, so the session-end
 * strip says "Couldn't start the shell", names the program and leads with
 * Edit connection, the way a shell that cannot be found before it spawns does.
 * A shell that ends with code 0 inside the same window never started either
 * (#8846): a Default shell path to a program that is not an interactive shell,
 * or a profile that runs `exit`. Closing its tab would only flash it away.
 */
import { t, tf } from "@/i18n/catalog";
import { shellFixInSettings } from "@/utils/connectionErrorHints";
import type { ConnectOverlayIdentity } from "@/utils/connectStages";

/** How soon after its start an exit counts as a start failure, in milliseconds. */
export const SHELL_START_WINDOW_MS = 2000;

/**
 * Exit codes that mean the program could not run: POSIX shells' 126 (found,
 * not executable) and 127 (not found), Windows cmd's 9009 (not recognised) and
 * `STATUS_DLL_NOT_FOUND` (0xC0000135, unsigned and signed).
 */
const START_FAILURE_CODES: ReadonlySet<number> = new Set([126, 127, 9009, 0xc0000135, -1073741515]);

/** The session types whose session is a shell termiHub starts (#8753). */
const SHELL_SESSION_TYPES: ReadonlySet<string> = new Set(["local", "wsl", "docker"]);

/**
 * Whether a session of `identity` is a shell termiHub starts: a local shell,
 * a WSL distribution's shell or a Docker / Podman shell, on this machine or
 * on an agent (#9506). An agent runs the same backends, so its shell that
 * exits at once never started either, as long as `agentLinkUp`: the agent
 * reported the exit over a live link. Once the link dropped, the session
 * ended with it and Reconnect is the fix.
 */
export function isStartedShell(
  identity: Pick<ConnectOverlayIdentity, "sessionType" | "viaAgent">,
  agentLinkUp = false
): boolean {
  if (!SHELL_SESSION_TYPES.has(identity.sessionType)) return false;
  return !identity.viaAgent || agentLinkUp;
}

/**
 * Whether a session that ran `uptimeMs` ended inside the start window
 * ({@link SHELL_START_WINDOW_MS}). An unknown uptime is not.
 */
export function endedInStartWindow(uptimeMs: number | undefined): boolean {
  return uptimeMs !== undefined && uptimeMs >= 0 && uptimeMs <= SHELL_START_WINDOW_MS;
}

/**
 * Whether an exit with `code`, `uptimeMs` after the session started, means
 * the shell never started: a "not found / not executable" code, or a clean
 * code 0 (#8846), within {@link SHELL_START_WINDOW_MS}. An unknown uptime or
 * code is a normal exit.
 */
export function isShellStartFailure(exit: {
  code: number | null | undefined;
  uptimeMs: number | undefined;
}): boolean {
  const { code, uptimeMs } = exit;
  if (code === null || code === undefined) return false;
  return endedInStartWindow(uptimeMs) && (code === 0 || START_FAILURE_CODES.has(code));
}

/**
 * The hint for a shell that exited at once, naming the program where the
 * connection says it: the Docker Shell setting, the WSL distribution, the local
 * shell. A Docker shell set to run as a user names the user (#9507): a user
 * the container lacks fails the exec at once with 126.
 * `savedConnection`: the fix is in this connection's settings.
 * `endedClean`: it ended with code 0, so it ran but is no interactive shell
 * (#8846).
 */
export function shellStartFailureHint(
  identity: Pick<
    ConnectOverlayIdentity,
    "sessionType" | "shellProgram" | "containerShell" | "distribution" | "shellUser"
  >,
  savedConnection: boolean,
  endedClean = false
): string {
  if (endedClean) return cleanStartHint(identity);
  switch (identity.sessionType) {
    case "docker":
      if (identity.shellUser) return tf("drop.shellStart.dockerUser", { user: identity.shellUser });
      return identity.containerShell
        ? tf("drop.shellStart.dockerNamed", { program: identity.containerShell })
        : t("drop.shellStart.docker");
    case "wsl":
      return identity.distribution
        ? tf("drop.shellStart.wslNamed", { distribution: identity.distribution })
        : t("drop.shellStart.wsl");
    default: {
      const program = identity.shellProgram?.trim();
      if (!program) return t("drop.shellStart.localDefault");
      return tf(savedConnection ? "drop.shellStart.localNamed" : "drop.shellStart.localUnsaved", {
        program,
      });
    }
  }
}

/** The hint for a shell that ended with code 0 at once (#8846), naming the program. */
function cleanStartHint(
  identity: Pick<ConnectOverlayIdentity, "sessionType" | "shellProgram" | "containerShell">
): string {
  const program =
    identity.sessionType === "docker"
      ? identity.containerShell
      : identity.sessionType === "wsl"
        ? undefined
        : identity.shellProgram?.trim();
  if (program) return tf("drop.shellStart.cleanNamed", { program });
  return identity.sessionType === "local"
    ? t("drop.shellStart.cleanDefault")
    : t("drop.shellStart.clean");
}

/**
 * Whether the fix for a shell that exited at once is in Settings ▸ General ▸
 * Default shell (#8846): a local shell, not run through an agent, that is the
 * default shell or that an unsaved terminal started, so there is no
 * connection whose Shell setting to edit. The connect screen's rule
 * ({@link shellFixInSettings}).
 */
export function shellStartFixInSettings(
  identity: Pick<ConnectOverlayIdentity, "sessionType" | "viaAgent" | "shellProgram">,
  savedConnection: boolean
): boolean {
  if (identity.viaAgent || identity.sessionType !== "local") return false;
  return shellFixInSettings("local", "not-found", {
    shellProgram: identity.shellProgram,
    savedConnection,
  });
}

/**
 * The connection-editor fields Edit connection focuses for a shell that
 * exited at once, most likely first: a Docker connection's Shell, a WSL
 * connection's distribution, a local connection's custom path, else its shell.
 * A Docker connection set to run as a user (`shellUser`) focuses its User
 * first (#9507).
 */
export function shellStartEditFields(sessionType: string, shellUser?: string): readonly string[] {
  switch (sessionType) {
    case "docker":
      return shellUser ? ["user", "shell"] : ["shell"];
    case "wsl":
      return ["distribution"];
    default:
      return ["customShellPath", "shell"];
  }
}
