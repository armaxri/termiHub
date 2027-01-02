/**
 * The status-bar chip for a Docker or Podman tab (#10267): the runtime and
 * what the session runs in, written as the connect card writes them (#8755):
 * `Docker: shop-web-1` (an existing container), `Docker: shop/web` (a Compose
 * service), `Docker: ubuntu:24.04` (the image a new container starts from),
 * `Podman: api`. The tooltip adds the shell, the user, the start directory
 * and, for an agent-hosted container, the agent.
 *
 * Pure so the wording is unit-tested; `DockerStatus` only renders it, the way
 * `LocalShellStatus` renders {@link import("./localShellChip").localShellChip}.
 */

import type { ConnectionConfig, TabContentType } from "@/types/terminal";
import { connectTargetOf, connectTypeLabel } from "@/utils/connectStages";
import { connectionConfigFields } from "@/utils/connectionConfigFields";
import type { SessionChip } from "@/utils/sessionStatusChips";
import { tf } from "@/i18n/catalog";

/** A non-blank string setting, trimmed, or `undefined`. */
function text(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** The tooltip's first line: the runtime and what kind of target it names. */
function targetLine(runtime: string, mode: string | undefined, target: string): string {
  if (mode === "existing") return tf("statusBar.docker.container", { runtime, target });
  if (mode === "compose") return tf("statusBar.docker.compose", { runtime, target });
  return tf("statusBar.docker.image", { runtime, target });
}

/**
 * The Docker/Podman chip for a terminal tab's config (a `docker` connection,
 * or an agent `remote-session` whose `sessionType` is `docker`), or `null`
 * for any other connection or a non-terminal tab. `agentName` names the agent
 * an agent-hosted container runs on.
 */
export function dockerChip(
  config: ConnectionConfig | undefined | null,
  contentType: TabContentType | undefined,
  agentName?: string
): SessionChip | null {
  if (contentType !== "terminal" || !config) return null;
  const fields = connectionConfigFields(config);
  const viaAgent = config.type === "remote-session";
  if (config.type !== "docker" && !(viaAgent && fields.sessionType === "docker")) return null;
  const runtime = connectTypeLabel("docker", text(fields, "runtime"));
  const { target } = connectTargetOf("docker", fields);
  const label = target ? `${runtime}: ${target}` : runtime;
  const shell = text(fields, "shell");
  const user = text(fields, "user");
  const dir = text(fields, "workingDirectory");
  const agent = viaAgent ? agentName?.trim() : undefined;
  const tooltip = [
    target ? targetLine(runtime, text(fields, "containerMode"), target) : runtime,
    ...(shell ? [tf("statusBar.docker.shell", { shell })] : []),
    ...(user ? [tf("statusBar.docker.user", { user })] : []),
    ...(dir ? [tf("statusBar.local.startDir", { dir })] : []),
    ...(agent ? [tf("statusBar.docker.agent", { agent })] : []),
  ].join("\n");
  return { label, tooltip };
}
