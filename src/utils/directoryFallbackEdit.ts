/**
 * Where a local shell's "starting directory not found" strip sends the user
 * to fix the directory (#6757). A WSL shell shows the same strip (#7000).
 *
 * - A saved direct connection that sets its own starting directory: its
 *   connection editor, on `startingDirectory`.
 * - A saved WSL connection: its connection editor, on `startingDirectory`.
 * - A direct shell without its own directory got the active workspace's
 *   default working directory (PROD-052): the workspace editor, on that field.
 * - An agent-hosted shell (local or WSL, #7008) opened from a saved agent
 *   definition: that definition's editor, on `startingDirectory`.
 * - Anything else (an unsaved terminal, an ad-hoc agent shell): nowhere; the
 *   strip offers only its dismiss.
 */
export type DirectoryFallbackEdit =
  | { kind: "connection"; connectionId: string }
  | { kind: "workspace"; workspaceId: string }
  | { kind: "agent-definition"; agentId: string; definitionId: string };

/** The connection settings field the editors focus. */
export const STARTING_DIRECTORY_FIELD = "startingDirectory";

/**
 * The agent session types that report a fallback: a local shell (#6757) and
 * a WSL shell on a Windows agent (#7008).
 */
const FALLBACK_SESSION_TYPES: ReadonlySet<string> = new Set(["local", "shell", "wsl"]);

/** What the strip needs to know about the tab. */
export interface DirectoryFallbackTab {
  config: { type: string; config?: unknown };
  connectionId?: string;
}

function text(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * Whether `tab` can start outside its starting directory and report it: a
 * local shell or a WSL shell (#7000), directly or on an agent (#7008).
 */
export function reportsDirectoryFallback(tab: DirectoryFallbackTab): boolean {
  if (tab.config.type === "local" || tab.config.type === "wsl") return true;
  if (tab.config.type !== "remote-session") return false;
  const inner = (tab.config.config ?? {}) as Record<string, unknown>;
  return FALLBACK_SESSION_TYPES.has(text(inner, "sessionType") ?? "");
}

/**
 * Where to edit the starting directory of `tab`, or `null` when there is no
 * saved place to edit. `activeWorkspaceId` is the workspace whose default a
 * direct shell without its own directory picked up.
 */
export function directoryFallbackEdit(
  tab: DirectoryFallbackTab,
  activeWorkspaceId: string | null
): DirectoryFallbackEdit | null {
  const inner = (tab.config.config ?? {}) as Record<string, unknown>;
  if (tab.config.type === "remote-session") {
    const agentId = text(inner, "agentId");
    const definitionId = text(inner, "definitionId");
    return agentId && definitionId ? { kind: "agent-definition", agentId, definitionId } : null;
  }
  if (tab.config.type === "wsl") {
    // The workspace default directory applies to local shells only.
    return tab.connectionId ? { kind: "connection", connectionId: tab.connectionId } : null;
  }
  if (tab.config.type !== "local") return null;
  if (!text(inner, STARTING_DIRECTORY_FIELD)) {
    return activeWorkspaceId ? { kind: "workspace", workspaceId: activeWorkspaceId } : null;
  }
  return tab.connectionId ? { kind: "connection", connectionId: tab.connectionId } : null;
}
