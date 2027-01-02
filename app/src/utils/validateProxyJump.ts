import type { JumpHostConfig, SavedConnection } from "@/types/connection";
import { getJumpHosts } from "@/utils/jumpHost";
import { validatePort } from "@/utils/fieldValidation";
import { quoteName } from "@/utils/joinWords";

/** An inline hop field the validator can mark (#8885). */
export type ProxyJumpField = "host" | "username" | "port";

/**
 * One blocking problem in a chain (#8885). A problem with one inline hop field
 * names its `hop` and `field`, so the editor marks that input; a chain-level
 * problem (a cycle, a missing or non-SSH saved connection) names neither.
 */
export interface ProxyJumpIssue {
  /** Zero-based index of the hop, for a problem with one hop field. */
  hop?: number;
  /** The hop field with the problem. */
  field?: ProxyJumpField;
  /** The whole sentence, naming the hop: "Hop 2: username is required." */
  message: string;
  /** What the marked field says under it: "Username is required". */
  fieldError?: string;
}

export interface ProxyJumpValidation {
  /** Every blocking problem, in hop order; save is prevented while any exist. */
  issues: ProxyJumpIssue[];
  /** Blocking problems as sentences: the messages of {@link issues}. */
  errors: string[];
  /** Non-blocking advisories — shown but do not prevent save. */
  warnings: string[];
}

/** The key of a hop field's error: `"<hop>.<field>"`, its path in the chain. */
export function proxyJumpFieldPath(hop: number, field: ProxyJumpField): string {
  return `${hop}.${field}`;
}

/** The hop-field problems, by {@link proxyJumpFieldPath}: what each field shows. */
export function proxyJumpFieldErrors(issues: readonly ProxyJumpIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    if (issue.hop === undefined || !issue.field) continue;
    const path = proxyJumpFieldPath(issue.hop, issue.field);
    out[path] ??= issue.fieldError ?? issue.message;
  }
  return out;
}

/** The problems no single hop field shows: said in the section's own list. */
export function proxyJumpChainErrors(issues: readonly ProxyJumpIssue[]): string[] {
  return issues.filter((issue) => !issue.field).map((issue) => issue.message);
}

/**
 * Context for validating saved-connection references in a chain. When omitted,
 * reference and circular-chain checks are skipped (inline-only validation).
 */
export interface ProxyJumpContext {
  /** All saved connections, used to resolve `connectionId` references. */
  connections: SavedConnection[];
  /** The id of the connection being edited, seeding circular detection. */
  currentConnectionId?: string;
}

/** Chains deeper than this are allowed but warned about (latency). */
const MAX_RECOMMENDED_HOPS = 5;

/**
 * Validate an SSH `proxyJump` chain for the connection editor.
 *
 * Inline hops require host + username; each such problem names its hop and
 * field (#8885). When `ctx` is supplied, hops that
 * reference a saved connection (`connectionId`) are additionally checked: the
 * connection must exist and be SSH, and the chain must not be circular (#940).
 */
export function validateProxyJump(
  hops: JumpHostConfig[],
  ctx?: ProxyJumpContext
): ProxyJumpValidation {
  const issues: ProxyJumpIssue[] = [];
  const warnings: string[] = [];
  const chain = (message: string) => issues.push({ message });

  hops.forEach((hop, i) => {
    const label = hops.length > 1 ? `Hop ${i + 1}` : "Jump host";
    if (hop.connectionId) {
      // Saved-connection reference: the target must exist and be SSH.
      if (ctx) {
        const ref = ctx.connections.find((c) => c.id === hop.connectionId);
        if (!ref) {
          chain(
            `${label}: referenced connection not found (it may have been deleted). ` +
              `Pick an existing SSH connection or switch to inline configuration.`
          );
        } else if (ref.config.type !== "ssh") {
          chain(`${label}: referenced connection ${quoteName(ref.name)} is not an SSH connection.`);
        }
      }
    } else {
      // Inline hop: require the fields needed to open the connection. The port
      // follows the shared `number | ""` blank-value convention (#1444) — a
      // cleared field is `""`, flagged required here rather than coerced.
      const field = (name: ProxyJumpField, fieldError: string) =>
        issues.push({
          hop: i,
          field: name,
          message: `${label}: ${fieldError.charAt(0).toLowerCase()}${fieldError.slice(1)}.`,
          fieldError,
        });
      // Worded like the hop's "address" label, not the target's Host (#10097).
      if (!hop.host?.trim()) field("host", "Address is required");
      if (!hop.username?.trim()) field("username", "Username is required");
      const portErr = validatePort(hop.port, { label: "Port" });
      if (portErr) field("port", portErr);
    }
  });

  if (ctx && hasCircularReference(hops, ctx)) {
    chain(
      "Circular jump host chain detected: a referenced connection routes back through this one."
    );
  }

  if (hops.length > MAX_RECOMMENDED_HOPS) {
    warnings.push(`Chain has ${hops.length} hops. Deep chains may add connection latency.`);
  }

  return { issues, errors: issues.map((issue) => issue.message), warnings };
}

/**
 * Detect a cycle reachable by following `connectionId` references. This is the
 * editor's save-time UX check; the authoritative connect-time safety net is the
 * backend resolver (`app/src-tauri/src/connection/jump_host_resolver.rs`), which runs
 * the same algorithm. Seeded with the connection being edited so a hop that
 * routes back through it (`A → B → A`) is caught.
 */
function hasCircularReference(hops: JumpHostConfig[], ctx: ProxyJumpContext): boolean {
  const visited = new Set<string>();
  if (ctx.currentConnectionId) visited.add(ctx.currentConnectionId);

  const walk = (chain: JumpHostConfig[]): boolean => {
    for (const hop of chain) {
      const refId = hop.connectionId;
      if (!refId) continue;
      if (visited.has(refId)) return true;
      const ref = ctx.connections.find((c) => c.id === refId);
      // Missing / non-SSH references are reported separately; they cannot cycle.
      if (!ref || ref.config.type !== "ssh") continue;
      visited.add(refId);
      if (walk(getJumpHosts(ref.config))) return true;
      visited.delete(refId);
    }
    return false;
  };

  return walk(hops);
}
