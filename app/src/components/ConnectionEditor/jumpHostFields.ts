/**
 * How the editor names and finds a jump-host hop's fields (#6477, #8885): the
 * hop card labels, the "Still needed" line and a refused Save all use these,
 * so a hop field is found by one stable test id everywhere (#8889).
 */
import type { SettingsField } from "@/types/schema";
import type { StillNeededField } from "@/components/ui/stillNeeded";
import {
  proxyJumpFieldPath,
  type ProxyJumpField,
  type ProxyJumpIssue,
} from "@/utils/validateProxyJump";
import { hasValue } from "./stillNeeded";

/** Kebab-case test-id slug for each hop field key (stable across the migration). */
const FIELD_TEST_SLUG: Record<string, string> = {
  host: "host",
  port: "port",
  username: "username",
  authMethod: "auth-method",
  keyPath: "key-path",
  password: "password",
  connectTimeoutSecs: "connect-timeout",
};

/** Every hop field's test id starts with this. */
const HOP_FIELD_PREFIX = "jump-host-";

/**
 * The test id of a hop's field, `jump-host-<field>-<hop>`: the input's own id,
 * and the key the "Still needed" line names it by.
 */
export function hopFieldTestId(hop: number, key: string): string {
  return `${HOP_FIELD_PREFIX}${FIELD_TEST_SLUG[key] ?? key}-${hop}`;
}

/** Whether a field key is a hop field's test id rather than a schema key. */
export function isHopFieldKey(key: string): boolean {
  return key.startsWith(HOP_FIELD_PREFIX);
}

/**
 * Prefix for a hop's field labels, so a scrolled-to field still says which host
 * it belongs to (#6477): "Jump host password", or "Hop 2 password" in a chain.
 */
export function hopLabelPrefix(index: number, total: number): string {
  return total === 1 ? "Jump host" : `Hop ${index + 1}`;
}

/**
 * Label words for hop fields whose schema label reads badly once prefixed
 * ("Jump host host", "Jump host method").
 */
const PREFIXED_LABEL: Record<string, string> = {
  host: "address",
  authMethod: "authentication method",
};

/**
 * `prefix` + the field's label with its first letter lowered, keeping an
 * acronym ("SSH key") as it is: "Jump host password", "Hop 2 connect timeout (s)".
 */
export function hopFieldLabel(prefix: string, key: string, label: string): string {
  const words = PREFIXED_LABEL[key] ?? label;
  const keepCase = /^[A-Z]{2}/.test(words);
  const rest = keepCase ? words : words.charAt(0).toLowerCase() + words.slice(1);
  return `${prefix} ${rest}`;
}

/** Fallback labels when the schema lacks a hop field. */
const DEFAULT_LABEL: Record<ProxyJumpField, string> = {
  host: "Host",
  username: "Username",
  port: "Port",
};

/**
 * The hop fields Save still needs, for the "Still needed" line (#8885): each
 * named by its card label ("jump host address", "hop 2 username") and keyed by
 * its test id, so the link goes to it. A hop field that holds a value (port
 * 99999) is `invalid`: named under "Fix:" (#8324).
 */
export function jumpHostStillNeededFields(
  issues: readonly ProxyJumpIssue[],
  hops: readonly Record<string, unknown>[],
  fields: readonly SettingsField[]
): StillNeededField[] {
  const out: StillNeededField[] = [];
  const seen = new Set<string>();
  for (const issue of issues) {
    if (issue.hop === undefined || !issue.field) continue;
    const path = proxyJumpFieldPath(issue.hop, issue.field);
    if (seen.has(path)) continue;
    seen.add(path);
    const schemaLabel =
      fields.find((f) => f.key === issue.field)?.label ?? DEFAULT_LABEL[issue.field];
    const label = hopFieldLabel(
      hopLabelPrefix(issue.hop, hops.length),
      issue.field,
      schemaLabel
    ).toLowerCase();
    const key = hopFieldTestId(issue.hop, issue.field);
    const value = hops[issue.hop]?.[issue.field];
    out.push(hasValue(value) ? { key, label, invalid: true } : { key, label });
  }
  return out;
}
