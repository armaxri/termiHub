/**
 * The words of the connection editor's Test result line (#6645): what a
 * successful test reached, and the label of the field a failure points at.
 */
import type { SettingsSchema } from "@/types/schema";
import {
  SECOND_FACTOR_FAILED_MESSAGE,
  isSecondFactorFailure,
  parseBackendError,
} from "@/utils/backendErrorCode";
import {
  backendFamilyFromSessionType,
  connectionErrorHeading,
  connectionErrorHint,
  connectionErrorKindFromCode,
  editFieldsForFailure,
  type BackendFamily,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { restingConnectHeading } from "@/components/Terminal/ConnectFailure";
import { connectionStateHeading } from "@/utils/connectionStateCopy";
import { getPlatform } from "@/utils/platform";

/** A non-empty trimmed string setting, or `undefined`. */
function text(settings: Record<string, unknown>, key: string): string | undefined {
  const value = settings[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** A port setting as a positive integer, or `undefined`. */
function port(settings: Record<string, unknown>, key = "port"): number | undefined {
  const value = settings[key];
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** `user@host:port`, leaving out the parts the form does not set. */
function hostTarget(settings: Record<string, unknown>, host: string): string {
  const user = text(settings, "username");
  const p = port(settings);
  return `${user ? `${user}@` : ""}${host}${p !== undefined ? `:${p}` : ""}`;
}

/**
 * The success line of a Test: what it reached, named by the connection's
 * target rather than its name (#6645) — "Reached ops@build.example.com:22",
 * "Opened /dev/ttyUSB0", "Found container web-1". A form without a target
 * setting falls back to the connection's name.
 */
export function testReachedText(
  typeId: string,
  settings: Record<string, unknown>,
  name: string
): string {
  switch (typeId) {
    case "serial": {
      const device = text(settings, "port");
      if (device) return `Opened ${device}`;
      break;
    }
    case "docker": {
      const container = text(settings, "existingContainer");
      if (container) return `Found container ${container}`;
      const service = text(settings, "composeService");
      if (service) return `Found service ${service}`;
      const image = text(settings, "image");
      if (image) return `Started ${image}`;
      break;
    }
    case "local": {
      const shell = text(settings, "shell") ?? text(settings, "shellType");
      return shell ? `Started ${shell}` : "Started the default shell";
    }
    case "wsl": {
      const distribution = text(settings, "distribution");
      if (distribution) return `Started ${distribution}`;
      break;
    }
    default: {
      const host = text(settings, "host");
      if (host) return `Reached ${hostTarget(settings, host)}`;
    }
  }
  return `Reached ${name.trim() || "the target"}`;
}

/**
 * The label of the first of `keys` the schema has, for the failure line's
 * "Go to …" action (#6645), or `null` when the form shows none of them.
 */
export function schemaFieldLabel(
  schema: SettingsSchema | undefined,
  keys: readonly string[]
): string | null {
  if (!schema) return null;
  for (const key of keys) {
    for (const group of schema.groups) {
      const field = group.fields.find((f) => f.key === key);
      if (field) return field.label;
    }
  }
  return null;
}

/** What the Test result line shows for a failed test (#6645). */
export interface TestFailure {
  /** The classified heading: "Host not found", "Timed out", … */
  heading: string;
  /** The curated one-line hint for the failure kind, when one exists. */
  hint: string | null;
  /** A fix command the hint suggests, when one exists. */
  command: string | null;
  /** The backend's own words, kept behind "Details". Empty when redundant. */
  raw: string;
  /** The form fields the failure points at, most likely first; empty for none. */
  fields: readonly string[];
}

/**
 * Classify a failed Test with the connect overlay's copy (#6645): the shared
 * heading and hint for the typed failure kind, the raw text for Details, and
 * the fields `editFieldsForFailure` points at. An unclassified failure has
 * the generic heading and no field to point at.
 */
export function classifyTestFailure(
  error: unknown,
  typeId: string,
  settings: Record<string, unknown> = {}
): TestFailure {
  const { code, message, authFailure } = parseBackendError(error);
  if (isSecondFactorFailure(error)) {
    // A mistyped one-time code after an accepted password (#3376): not a
    // credential problem, so no field to fix.
    return {
      heading: "Verification failed",
      hint: SECOND_FACTOR_FAILED_MESSAGE,
      command: null,
      raw: "",
      fields: [],
    };
  }
  // A wrong passphrase and a method the server does not accept name
  // themselves, as on the connect overlay (#8841, #8842).
  const kind = connectionErrorKindFromCode(code, authFailure);
  const family = backendFamilyFromSessionType(typeId);
  const keyPath = text(settings, "keyPath") ?? text(settings, "sshKeyPath");
  // A rejected key gets its own hint (#7075).
  const authMethod = text(settings, "authMethod");
  // A refused RDP security negotiation says what to set instead (#7108).
  const securityMode = text(settings, "securityMode");
  const hint = connectionErrorHint(family, kind, getPlatform(), {
    keyPath,
    authMethod,
    securityMode,
    ...(authFailure && { acceptedAuthMethods: authFailure.acceptedMethods }),
  });
  return {
    heading: testFailureHeading(kind, family, authMethod),
    hint: hint?.text ?? null,
    command: hint?.command ?? null,
    // A test's key or certificate review also ends this way when nobody
    // answered it, so the backend's words, which say which, stay available.
    raw: message,
    fields: kind === "other" ? [] : editFieldsForFailure(kind, family),
  };
}

/**
 * The heading of a failed Test: the connect overlay's (#5183), except a
 * rejected sign-in names itself, and an unaccepted host key or certificate
 * does not claim the user rejected it — a review left unanswered ends the
 * same way (#6645). A failure without a heading of its own takes the shared
 * connection-state word (#6159), like every other surface.
 */
function testFailureHeading(
  kind: ConnectionErrorKind,
  family: BackendFamily,
  authMethod?: string
): string {
  switch (kind) {
    case "auth":
      return "Authentication failed";
    case "host-key-rejected":
      return family === "rdp" ? "Certificate not accepted" : "Host key not accepted";
    case "timeout":
      return restingConnectHeading("timeout", kind);
    case "auth-method":
      return connectionErrorHeading(kind, family, false, undefined, undefined, authMethod) ?? "";
    default:
      return connectionErrorHeading(kind) ?? connectionStateHeading("failed");
  }
}
