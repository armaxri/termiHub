import { getPlatform } from "@/utils/platform";
import { listAvailableShells } from "@/services/api";
import type { ConnectionConfig, ShellType } from "@/types/terminal";

type Platform = ReturnType<typeof getPlatform>;

/**
 * Copyable shell command that starts the local SSH agent so key auth can
 * succeed, tailored to the host OS.
 *
 * The remedy differs fundamentally by platform, so a single hardcoded command is
 * wrong on the others (#2088): Windows' `ssh-agent` is a disabled service that
 * must be enabled and started (elevated), whereas macOS/Linux have no such
 * service — the user starts an agent for the shell and adds keys. Showing the
 * Windows PowerShell `Set-Service ssh-agent` line on macOS/Linux is
 * non-actionable, so callers must branch on {@link getPlatform}.
 *
 * `ConnectionEditor`'s "Set up SSH agent" button launches these same remedies in
 * a shell tab; this helper is the copyable-hint form shown on the connection
 * overlay. Keeping the wording here means the two surfaces can't silently drift.
 */
export function sshAgentStartCommand(platform: Platform = getPlatform()): string {
  if (platform === "windows") {
    return "Start-Process powershell -Verb RunAs -ArgumentList 'Set-Service ssh-agent -StartupType Manual; Start-Service ssh-agent'";
  }
  return 'eval "$(ssh-agent -s)" && ssh-add';
}

/**
 * The name of the step that opens the shell tab below, and that tab's title:
 * the same words on the connection editor's button, the agent-forwarding
 * strip and a remote agent's failed row (#9467).
 */
export const SSH_AGENT_SETUP_LABEL = "Set up SSH agent";

/** The shell tab that sets up the local SSH agent: its title and config. */
export interface SshAgentSetupTab {
  title: string;
  config: ConnectionConfig;
}

/**
 * The "Set up SSH agent" shell tab for the host OS (#6966: shared by the
 * connection editor and the agent-forwarding notice), or `null` when no
 * local shell is available. Windows' `ssh-agent` is a service that is
 * disabled by default: enable and start it (elevated), then add the user's
 * keys. macOS / Linux start an agent for the shell (if none is running) and
 * add the default keys; `ssh-add` alone errors when no agent is reachable.
 */
export function sshAgentSetupTab(
  shells: readonly string[],
  platform: Platform = getPlatform()
): SshAgentSetupTab | null {
  if (shells.length === 0) return null;
  const title = SSH_AGENT_SETUP_LABEL;
  if (platform === "windows") {
    return {
      title,
      config: {
        type: "local",
        config: {
          shell: "powershell" as ShellType,
          initialCommand:
            "Start-Process powershell -Verb RunAs -ArgumentList 'Set-Service ssh-agent -StartupType Manual; Start-Service ssh-agent; ssh-add; pause'",
        },
      },
    };
  }
  return {
    title,
    config: {
      type: "local",
      config: {
        shell: (shells[0] as ShellType) ?? "bash",
        initialCommand: 'eval "$(ssh-agent -s)" && ssh-add',
      },
    },
  };
}

/** Open the "Set up SSH agent" shell tab; a no-op when no local shell is available. */
export async function openSshAgentSetupTab(
  addTab: (title: string, connectionType: string, config?: ConnectionConfig) => string
): Promise<void> {
  const tab = sshAgentSetupTab(await listAvailableShells());
  if (tab) addTab(tab.title, "local", tab.config);
}
