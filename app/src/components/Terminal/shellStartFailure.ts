/**
 * A shell that exits right after it starts never started (#8753).
 *
 * A Docker / Podman Shell set to a program the image lacks, a WSL distribution
 * whose default shell is broken or a local shell script that fails all spawn,
 * then exit at once with "command not found" (127) or "cannot execute" (126).
 * Restart runs the same command and fails the same way, so the session-end
 * strip says "Couldn't start the shell", names the program and leads with
 * Edit connection, the way a shell that cannot be found before it spawns does.
 */
import { t, tf } from "@/i18n/catalog";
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
 * Whether a session of `identity` is a shell termiHub starts on this machine:
 * a local shell, a WSL distribution's shell or a Docker / Podman shell, not
 * one run through an agent.
 */
export function isStartedShell(
  identity: Pick<ConnectOverlayIdentity, "sessionType" | "viaAgent">
): boolean {
  return !identity.viaAgent && SHELL_SESSION_TYPES.has(identity.sessionType);
}

/**
 * Whether an exit with `code`, `uptimeMs` after the session started, means
 * the shell never started: a "not found / not executable" code within
 * {@link SHELL_START_WINDOW_MS}. An unknown uptime or code is a normal exit.
 */
export function isShellStartFailure(exit: {
  code: number | null | undefined;
  uptimeMs: number | undefined;
}): boolean {
  const { code, uptimeMs } = exit;
  if (code === null || code === undefined || uptimeMs === undefined) return false;
  return uptimeMs >= 0 && uptimeMs <= SHELL_START_WINDOW_MS && START_FAILURE_CODES.has(code);
}

/**
 * The hint for a shell that exited at once, naming the program where the
 * connection says it: the Docker Shell setting, the WSL distribution, the local
 * shell. `savedConnection`: the fix is in this connection's settings.
 */
export function shellStartFailureHint(
  identity: Pick<
    ConnectOverlayIdentity,
    "sessionType" | "shellProgram" | "containerShell" | "distribution"
  >,
  savedConnection: boolean
): string {
  switch (identity.sessionType) {
    case "docker":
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

/**
 * The connection-editor fields Edit connection focuses for a shell that
 * exited at once, most likely first: a Docker connection's Shell, a WSL
 * connection's distribution, a local connection's custom path, else its shell.
 */
export function shellStartEditFields(sessionType: string): readonly string[] {
  switch (sessionType) {
    case "docker":
      return ["shell"];
    case "wsl":
      return ["distribution"];
    default:
      return ["customShellPath", "shell"];
  }
}
