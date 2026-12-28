import type { JumpHostConfig } from "@/types/connection";
import { rowTooltip } from "@/utils/rowTooltip";
import { sessionHistoryTitle, sessionTypeBadge } from "@/utils/sessionHistoryTitle";
import { jumpHostTooltip } from "@/utils/jumpHost";

/** What a connection row's tooltip is built from (#8229). */
export interface ConnectionRowTooltipInput {
  /** The connection's type id (`ssh`, `local`, a plugin's type, an agent's `shell`). */
  type: string;
  /** Its settings, for the address it connects to. */
  config?: Record<string, unknown>;
  /** The type's display name from the type registry, for types without a short badge. */
  typeName?: string | null;
  /**
   * Why it cannot be used now, what the row's mark says (its plugin is missing
   * or switched off), or the state an agent favorite shows; nothing otherwise.
   */
  state?: string | null;
  /** The jump-host chain it connects through. */
  jumpHosts?: readonly JumpHostConfig[];
  /** The agent it runs on, for a connection saved on an agent. */
  agentName?: string | null;
  /** Its folder path, where the row does not show it (the flat Favorites list). */
  folder?: string | null;
  /** What runs when it connects ("When it connects: runs …"). */
  connectLine?: string | null;
  /** It starts a background session on its agent (#9895): a line of its own. */
  background?: boolean;
}

/**
 * An agent's `shell` is the local shell on its host (#9895): it reads as the
 * `local` type, `Local · Bash`, as a saved local connection does.
 */
function canonicalType(type: string): string {
  return type === "shell" ? "local" : type;
}

/**
 * `ssh` → `SSH`; a type without a badge by its registry name, any other
 * capitalized; `null` for a plugin's type the registry
 * does not know (its plugin is missing: the state line says so).
 */
function typeLabel(type: string, typeName?: string | null): string | null {
  const badge = sessionTypeBadge(type);
  if (badge !== type) return badge;
  if (typeName) return typeName;
  if (type.includes(":")) return null;
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/**
 * Where it connects, as the Recent row names the same host (`admin@prod`,
 * `/dev/ttyUSB0`, `zsh`); an SSH port that is not 22 after it. `null` when the
 * settings name no address.
 */
function addressOf(type: string, config: Record<string, unknown> | undefined): string | null {
  if (!config) return null;
  const title = sessionHistoryTitle(type, { type, config } as never);
  // The title's fallbacks, not an address the user gave.
  if (title === type || title === "host") return null;
  if (type === "ssh") {
    const port = config.port;
    if ((typeof port === "number" || typeof port === "string") && String(port) !== "22") {
      return `${title}:${port}`;
    }
  }
  return title;
}

/**
 * A connection row's tooltip lines under its name (#8229), the shared
 * `rowTooltip()` recipe (#8199) every list row follows: the state once when the
 * row shows a mark, then the type with the address it connects to
 * (`SSH · deploy@build.example.com`), "Background session" when it starts
 * one on its agent, the jump hosts it goes through, the agent it runs on, its folder where the row does not show it, and what runs
 * when it connects. How to open it (double-click, Enter, ▷) is the row's own
 * affordance, not a tooltip line. The Connections tree and Favorites both use it.
 */
export function connectionRowTooltip({
  type,
  config,
  typeName,
  state,
  jumpHosts = [],
  agentName,
  folder,
  connectLine,
  background = false,
}: ConnectionRowTooltipInput): string[] {
  const kind = canonicalType(type);
  const label = typeLabel(kind, typeName);
  const address = addressOf(kind, config);
  return rowTooltip({
    state,
    facts: [
      [label, address].filter(Boolean).join(" · "),
      background ? "Background session" : null,
      jumpHosts.length > 0 ? jumpHostTooltip([...jumpHosts]) : null,
      agentName ? `On ${agentName}` : null,
      folder ? `In ${folder}` : null,
      connectLine,
    ],
  });
}

/**
 * The row's tooltip text (`title` of the tree row): its name, then the lines,
 * one per line, as every list row's tooltip reads (#8199).
 */
export function connectionRowTitle(name: string, lines: readonly string[]): string {
  return [name, ...lines].join("\n");
}
