/**
 * Machine-local confirmation of imported workspace commands and inline
 * connection configs (#4434).
 *
 * An import (or a `--workspace-file`) moves every tab's `initialCommand` to
 * `pendingInitialCommand` and flags every `inlineConfig` with
 * `inlineConfigUnconfirmed` (see `app/src-tauri/src/workspace/import_trust.rs`).
 * Nothing pending is typed into a session and no flagged inline config
 * connects until the user confirms it on this machine. A confirmation adds a
 * key to `AppSettings.workspaceImportAllowlist`, which no workspace file can
 * write:
 *
 * - `cmd:<sha256>` of the command's exact text, and
 * - `conn:<sha256>` of the inline config's canonical JSON.
 *
 * Keying on the content means any change to a command or a connection config
 * needs a new confirmation. Locally created workspaces never carry the pending
 * fields, so this module leaves them untouched.
 */
import { connectTypeLabel } from "@/utils/connectStages";
import { getWorkspaceLeaves } from "@/utils/workspaceLayout";
import type {
  UntrustedImportedTab,
  WorkspaceLayoutNode,
  WorkspaceTabDef,
  WorkspaceTabGroupDef,
} from "@/types/workspace";
import { countOf, quoteName } from "@/utils/joinWords";

/**
 * A tab def as {@link resolveImportTrust} returns it: also whether the saved
 * connection it opens changed elsewhere since it was confirmed here (#6065). Never
 * stored.
 */
export type TrustedTabDef = WorkspaceTabDef & { savedConnectionUnconfirmed?: boolean };

const COMMAND_KEY_PREFIX = "cmd:";
const CONNECTION_KEY_PREFIX = "conn:";

/** JSON with object keys sorted at every level, so equal content hashes equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The allowlist key for an imported command's exact text. */
export async function importedCommandKey(command: string): Promise<string> {
  return COMMAND_KEY_PREFIX + (await sha256Hex(command));
}

/** The allowlist key for an imported inline connection config. */
export async function importedConnectionKey(inlineConfig: unknown): Promise<string> {
  return CONNECTION_KEY_PREFIX + (await sha256Hex(canonicalJson(inlineConfig)));
}

/** Whether `key` has been confirmed on this machine. */
export function isImportConfirmed(allowlist: readonly string[] | undefined, key: string): boolean {
  return (allowlist ?? []).includes(key);
}

/** `allowlist` with `key` added (once). */
export function withImportConfirmed(
  allowlist: readonly string[] | undefined,
  key: string
): string[] {
  const current = allowlist ?? [];
  return current.includes(key) ? [...current] : [...current, key];
}

/** `allowlist` without any of `keys` (#4445). */
export function withImportsRevoked(
  allowlist: readonly string[] | undefined,
  keys: readonly string[]
): string[] {
  const revoked = new Set(keys);
  return (allowlist ?? []).filter((key) => !revoked.has(key));
}

/** Whether an allowlist key confirms a command or an inline connection config. */
export function importKeyKind(key: string): "command" | "connection" | "unknown" {
  if (key.startsWith(COMMAND_KEY_PREFIX)) return "command";
  if (key.startsWith(CONNECTION_KEY_PREFIX)) return "connection";
  return "unknown";
}

/** One held command or inline connection config of an imported workspace. */
export interface ImportedItem {
  /** Positional id (`<group>-<leaf>-<tab>-cmd|conn`), stable for one layout. */
  id: string;
  kind: "command" | "connection";
  /** `<tab title> (<group name>)`. */
  tabLabel: string;
  /** What runs or opens, shown verbatim. */
  text: string;
  /** Resolves to the allowlist key for this item. */
  key: () => Promise<string>;
}

/**
 * Every held item (a `pendingInitialCommand` or an `inlineConfigUnconfirmed`
 * inline config) in a workspace's tab groups, in layout order. Locally created
 * workspaces carry none, so this returns an empty list for them.
 */
export function collectImportedItems(groups: readonly WorkspaceTabGroupDef[]): ImportedItem[] {
  const items: ImportedItem[] = [];
  groups.forEach((group, g) => {
    getWorkspaceLeaves(group.layout).forEach((leaf, l) => {
      leaf.tabs.forEach((tab, t) => {
        const tabLabel = `${tab.title ?? "Tab"} (${group.name})`;
        const base = `${g}-${l}-${t}`;
        if (tab.inlineConfigUnconfirmed && tab.inlineConfig) {
          const inline = tab.inlineConfig;
          const summary = describeImportedConnection(inline);
          const parts = [summary.typeLabel, summary.target].filter(Boolean).join(" ");
          const runs = summary.embeddedCommand
            ? ` (runs ${quoteName(summary.embeddedCommand)})`
            : "";
          items.push({
            id: `${base}-conn`,
            kind: "connection",
            tabLabel,
            text: parts + runs,
            key: () => importedConnectionKey(inline),
          });
        }
        if (tab.pendingInitialCommand) {
          const command = tab.pendingInitialCommand;
          items.push({
            id: `${base}-cmd`,
            kind: "command",
            tabLabel,
            text: command,
            key: () => importedCommandKey(command),
          });
        }
      });
    });
  });
  return items;
}

async function resolveTab(
  tab: WorkspaceTabDef,
  allowlist: readonly string[],
  isUnconfirmed: (ref: string) => Promise<boolean>
): Promise<WorkspaceTabDef> {
  let next: TrustedTabDef = tab;
  // A saved connection changed elsewhere since it was confirmed here (#6065): the
  // tab waits like an imported inline config. Nothing of it is written back.
  if (tab.connectionRef && (await isUnconfirmed(tab.connectionRef))) {
    next = { ...next, savedConnectionUnconfirmed: true };
  }
  const pending = tab.pendingInitialCommand;
  if (pending && isImportConfirmed(allowlist, await importedCommandKey(pending))) {
    const { pendingInitialCommand: _promoted, ...rest } = next;
    next = { ...rest, initialCommand: pending };
  }
  if (
    tab.inlineConfigUnconfirmed &&
    tab.inlineConfig &&
    isImportConfirmed(allowlist, await importedConnectionKey(tab.inlineConfig))
  ) {
    const { inlineConfigUnconfirmed: _confirmed, ...rest } = next;
    next = rest;
  }
  return next;
}

async function resolveLayout(
  node: WorkspaceLayoutNode,
  allowlist: readonly string[],
  isUnconfirmed: (ref: string) => Promise<boolean>
): Promise<WorkspaceLayoutNode> {
  if (node.type === "leaf") {
    return {
      ...node,
      tabs: await Promise.all(node.tabs.map((t) => resolveTab(t, allowlist, isUnconfirmed))),
    };
  }
  return {
    ...node,
    children: await Promise.all(
      node.children.map((c) => resolveLayout(c, allowlist, isUnconfirmed))
    ),
  };
}

/**
 * Apply this machine's confirmations to a workspace's tab groups before they
 * are launched: a pending command the user confirmed becomes the tab's
 * `initialCommand`, and a confirmed inline config loses its unconfirmed flag.
 * Everything else stays pending. A tab whose saved connection `isUnconfirmed`
 * (#6065) is held like an unconfirmed inline config. Returns new groups; the
 * input is not mutated.
 */
export async function resolveImportTrust(
  groups: WorkspaceTabGroupDef[],
  allowlist: readonly string[] | undefined,
  isUnconfirmed: (connectionRef: string) => Promise<boolean> = async () => false
): Promise<WorkspaceTabGroupDef[]> {
  const list = allowlist ?? [];
  return Promise.all(
    groups.map(async (g) => ({ ...g, layout: await resolveLayout(g.layout, list, isUnconfirmed) }))
  );
}

/** Connection types that open a connection elsewhere rather than start a local program. */
const NON_SPAWNING_TYPES = new Set(["ssh", "telnet", "serial", "remote-session", "rdp", "vnc"]);

/** What an imported inline connection config would open, for the confirmation prompt. */
export interface ImportedConnectionSummary {
  /** The connection type (`local`, `ssh`, …), or `unknown`. */
  type: string;
  /**
   * The type's display name (`SSH`, `Local shell`, …), never the raw id (#8466).
   * A plugin type falls back to its id, capitalised; the prompt prefers the
   * registered display name where it knows it.
   */
  typeLabel: string;
  /** Where it connects: `user@host:port`, a shell, a distribution, a port or an image. */
  target?: string;
  /** A command embedded in the config (`config.initialCommand`), run after it starts. */
  embeddedCommand?: string;
  /** Whether opening it starts a program on this machine. */
  spawnsLocalProcess: boolean;
}

function readString(bag: Record<string, unknown>, key: string): string | undefined {
  const value = bag[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function describeTarget(type: string, bag: Record<string, unknown>): string | undefined {
  switch (type) {
    case "ssh":
    case "telnet": {
      const host = readString(bag, "host");
      if (!host) return undefined;
      const user = readString(bag, "username");
      const port = typeof bag["port"] === "number" ? `:${bag["port"]}` : "";
      return `${user ? `${user}@` : ""}${host}${port}`;
    }
    case "local": {
      const shell = readString(bag, "shell") ?? readString(bag, "shellType");
      // The type label already says "Local shell": the target is the shell itself.
      return shell ?? undefined;
    }
    case "wsl": {
      const distribution = readString(bag, "distribution");
      return distribution ? `distribution ${distribution}` : undefined;
    }
    case "serial": {
      const port = readString(bag, "port");
      return port ? `port ${port}` : undefined;
    }
    case "docker": {
      const image = readString(bag, "image");
      if (image) return `image ${image}`;
      const container = readString(bag, "existingContainer");
      return container ? `container ${container}` : undefined;
    }
    default:
      return readString(bag, "host");
  }
}

/**
 * Summarize an inline connection config (`{ type, config }`) for display. Reads
 * only display fields, never secrets. Mirrors the backend's import notice
 * (`describe_inline_config` in `import_trust.rs`).
 */
export function describeImportedConnection(inlineConfig: unknown): ImportedConnectionSummary {
  const outer =
    inlineConfig !== null && typeof inlineConfig === "object"
      ? (inlineConfig as Record<string, unknown>)
      : {};
  const type = typeof outer["type"] === "string" && outer["type"] ? outer["type"] : "unknown";
  const inner = outer["config"];
  const bag = inner !== null && typeof inner === "object" ? (inner as Record<string, unknown>) : {};
  return {
    type,
    typeLabel: connectTypeLabel(type),
    target: describeTarget(type, bag),
    embeddedCommand: readString(bag, "initialCommand"),
    spawnsLocalProcess: !NON_SPAWNING_TYPES.has(type),
  };
}

/**
 * How many held items (a pending command or an unconfirmed inline connection) a
 * workspace's tab groups still carry on this machine: those not in `allowlist`
 * (#8545). The sidebar marks a workspace row while this is above zero.
 */
export async function countHeldImports(
  groups: readonly WorkspaceTabGroupDef[],
  allowlist: readonly string[] | undefined
): Promise<number> {
  const items = collectImportedItems(groups);
  if (items.length === 0) return 0;
  const keys = await Promise.all(items.map((item) => item.key()));
  return keys.filter((key) => !isImportConfirmed(allowlist, key)).length;
}

/**
 * The untrusted part of the workspace import notice (#4434, #8545), or `null`
 * when no imported tab carries a command or an inline connection config. One
 * line: how many tabs wait. The tabs themselves are listed where they are
 * confirmed (the workspace editor), which the notice's Review opens.
 */
export function formatUntrustedImportNotice(tabs: readonly UntrustedImportedTab[]): string | null {
  if (tabs.length === 0) return null;
  const one = tabs.length === 1;
  return (
    `${countOf(tabs.length, "tab")} ${one ? "waits" : "wait"} for your confirmation ` +
    `before ${one ? "it runs or connects" : "they run or connect"}.`
  );
}

/**
 * Where the import notice's Review goes (#8545): the one imported workspace
 * whose tabs wait (its editor lists them with Confirm), or the workspace list
 * when they are spread over several (each held row carries the mark). `null`
 * when nothing waits. The workspace is named by id (#8984), never by name.
 */
export type ImportReviewTarget = { kind: "workspace"; workspaceId: string } | { kind: "list" };

/** The {@link ImportReviewTarget} for an import's held tabs. */
export function importReviewTarget(
  tabs: readonly UntrustedImportedTab[]
): ImportReviewTarget | null {
  const ids = [...new Set(tabs.map((tab) => tab.workspaceId))];
  if (ids.length === 0) return null;
  return ids.length === 1 ? { kind: "workspace", workspaceId: ids[0] } : { kind: "list" };
}

/** A name the backend quoted, with curly or straight quotes. */
const QUOTED = `[“"'](.+?)[”"']`;

const MISSING_CONNECTION = new RegExp(
  `^Workspace ${QUOTED} references connection ${QUOTED}, which no longer exists\\b`
);
const AMBIGUOUS_CONNECTION = new RegExp(
  `^Workspace ${QUOTED} references connection ${QUOTED}, which matches several connections \\(in (.+?)\\)`
);

/**
 * An import warning in plain words (#8545). The backend's warnings name the
 * workspace and the connection a tab points at; this says what it means for
 * the user, with the names in the copy's quotes. A warning it does not know
 * stands as the backend wrote it.
 */
export function formatImportWarning(warning: string): string {
  const missing = MISSING_CONNECTION.exec(warning);
  if (missing) {
    const [, workspace, connection] = missing;
    return (
      `A tab in ${quoteName(workspace)} opens ${quoteName(connection)}, a connection that does ` +
      `not exist here. The tab stays, but it won't connect until that connection is back.`
    );
  }
  const ambiguous = AMBIGUOUS_CONNECTION.exec(warning);
  if (ambiguous) {
    const [, workspace, connection, sources] = ambiguous;
    return (
      `A tab in ${quoteName(workspace)} opens ${quoteName(connection)}, a name several ` +
      `connections share (in ${sources}). The tab stays unlinked: rename one and import again, ` +
      `or pick its connection in the workspace editor.`
    );
  }
  return warning;
}
