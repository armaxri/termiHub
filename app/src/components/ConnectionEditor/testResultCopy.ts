/**
 * The words of the connection editor's Test result line (#6645): what a
 * successful test reached, and the label of the field a failure points at.
 */
import { t } from "@/i18n/catalog";
import type { SettingsSchema } from "@/types/schema";
import type { JumpHostFailure } from "@/types/generated/JumpHostFailure";
import type { TestConnectionOutcome } from "@/types/generated/TestConnectionOutcome";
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
  hopEditFieldForFailure,
  startsAShell,
  type BackendFamily,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { restingConnectHeading } from "@/components/Terminal/ConnectFailure";
import { connectionStateHeading } from "@/utils/connectionStateCopy";
import { connectOverlayIdentity } from "@/utils/connectStages";
import { containerImageOf } from "@/utils/containerImage";
import { getPlatform } from "@/utils/platform";
import { hopFieldLabel, hopFieldTestId, hopLabelPrefix } from "./jumpHostFields";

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

/** The jump-host hops of an SSH form, in chain order. */
function hopsOf(settings: Record<string, unknown>): Record<string, unknown>[] {
  const hops = settings.proxyJump;
  return Array.isArray(hops)
    ? hops.filter((h): h is Record<string, unknown> => typeof h === "object" && h !== null)
    : [];
}

/** A hop's saved-connection id, when it references one. */
function hopConnectionId(hop: Record<string, unknown>): string | undefined {
  return text(hop, "connectionId");
}

/**
 * " via bastion" for one jump host — a saved one by its connection's name —
 * " via 2 jump hosts" for a chain, and nothing without one (#8889).
 */
function viaText(
  settings: Record<string, unknown>,
  savedHopName?: (connectionId: string) => string | undefined
): string {
  const hops = hopsOf(settings);
  if (hops.length === 0) return "";
  if (hops.length > 1) return ` via ${hops.length} jump hosts`;
  const id = hopConnectionId(hops[0]);
  const name = (id ? savedHopName?.(id) : undefined) ?? text(hops[0], "host");
  return ` via ${name ?? "a jump host"}`;
}

/**
 * How far a successful Test of a connection got (#9104), the one rule every
 * type's success line follows:
 *
 * - `"signed-in"`: the Test signed in. SSH authenticates during the connect,
 *   VNC runs its whole handshake and authentication inside `connect()`, and
 *   the RDP probe waits for CredSSP before tearing down
 *   (`graphical_probe.rs`).
 * - `"sign-in-unchecked"`: the connection signs in, but the Test ended before
 *   the server's verdict. Telnet's auto-login runs later in the session's
 *   reader thread, after the Test has torn down; RDP over plain TLS sends the
 *   credentials without CredSSP, so the server decides only in the session.
 *   For RDP the security the server negotiated decides (#9119), not the
 *   configured mode: in Auto a server may select TLS.
 * - `"reached"`: the target answered and there is no sign-in to check.
 */
export type TestVerified = "signed-in" | "sign-in-unchecked" | "reached";

/**
 * How far a successful Test of `typeId` with `settings` got (#9104).
 * `outcome` is what the backend reported: for RDP the security the server
 * negotiated (#9119).
 */
export function testVerified(
  typeId: string,
  settings: Record<string, unknown>,
  outcome?: TestConnectionOutcome | null
): TestVerified {
  switch (typeId) {
    case "ssh":
    case "vnc":
      return "signed-in";
    case "rdp":
      return rdpSecurity(settings, outcome) === "credSsp" ? "signed-in" : "sign-in-unchecked";
    case "telnet":
      // Auto-login is on exactly when the Login choice is "password", as in
      // the backend's `parse_session_options`.
      return text(settings, "authMethod") === "password" ? "sign-in-unchecked" : "reached";
    default:
      return "reached";
  }
}

/**
 * The security an RDP Test ran with (#9119): the one the server negotiated,
 * else what the settings force — NLA is CredSSP only, TLS never runs it. Auto
 * without a report is TLS: nothing says the credentials were checked.
 */
function rdpSecurity(
  settings: Record<string, unknown>,
  outcome?: TestConnectionOutcome | null
): "credSsp" | "tls" {
  if (outcome?.security) return outcome.security;
  return text(settings, "securityMode") === "nla" ? "credSsp" : "tls";
}

/** The words after a target the Test reached but whose sign-in it did not check (#9104). */
export const SIGN_IN_UNCHECKED_SUFFIX = " · sign-in not checked";

/**
 * The success line of a Test: what it reached, named by the connection's
 * target rather than its name (#6645) — "Opened /dev/ttyUSB0", "Found
 * container web-1". It claims exactly what the Test verified
 * ({@link testVerified}, #9104): a Test that signs in says so and names the
 * user and the route, "Signed in as ops on db:22 via bastion" (#8889), "Signed
 * in as builder on win:3389"; one that stopped before the sign-in says
 * "Reached console:23 · sign-in not checked". A form without a target setting
 * falls back to the connection's name. `savedHopName` names a jump host that
 * references a saved connection; `outcome` is the backend's report of the
 * Test, for RDP the negotiated security (#9119).
 */
export function testReachedText(
  typeId: string,
  settings: Record<string, unknown>,
  name: string,
  savedHopName?: (connectionId: string) => string | undefined,
  outcome?: TestConnectionOutcome | null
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
      if (!host) break;
      const via = typeId === "ssh" ? viaText(settings, savedHopName) : "";
      const p = port(settings);
      const where = `${host}${p !== undefined ? `:${p}` : ""}`;
      switch (testVerified(typeId, settings, outcome)) {
        case "signed-in": {
          const user = text(settings, "username");
          const lead = user ? `Signed in as ${user} on ${where}` : `Signed in to ${where}`;
          return `${lead}${via}`;
        }
        case "sign-in-unchecked":
          // No user named: nobody signed in as them.
          return `Reached ${where}${via}${SIGN_IN_UNCHECKED_SUFFIX}`;
        case "reached":
          return `Reached ${hostTarget(settings, host)}${via}`;
      }
    }
  }
  return `Reached ${name.trim() || "the target"}`;
}

/** The words after a remote agent's Test result: the Test signed in over SSH only (#9358). */
export const AGENT_NOT_CHECKED_SUFFIX = ". The agent is checked when you connect.";

/**
 * The success line of a remote agent's Test (#9358): the SSH sign-in it
 * reached, "Signed in as ops on host:22. The agent is checked when you
 * connect." The Test checks the agent's SSH transport only, so the line says
 * when the agent itself is checked (#9104).
 */
export function agentTestReachedText(settings: Record<string, unknown>, name: string): string {
  return `${testReachedText("ssh", settings, name)}${AGENT_NOT_CHECKED_SUFFIX}`;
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
  /**
   * The jump host the failure happened at and the hop field it points at
   * (#8889); absent for a failure at the target. `fields` then holds that
   * field's test id.
   */
  hop?: { index: number; total: number; field: string };
}

/**
 * The label of the field a failed Test's "Go to …" step focuses (#6645), or
 * `null` when the form shows none: a hop field reads like its card label,
 * "Jump host port" or "Hop 2 address" (#8889).
 */
export function testFailureFieldLabel(
  schema: SettingsSchema | undefined,
  failure: TestFailure
): string | null {
  const { hop } = failure;
  if (!hop) return schemaFieldLabel(schema, failure.fields);
  const label = schemaFieldLabel(schema, [hop.field]) ?? HOP_FIELD_FALLBACK_LABEL[hop.field];
  return hopFieldLabel(hopLabelPrefix(hop.index, hop.total), hop.field, label ?? hop.field);
}

/** Labels for hop fields the target's schema does not have. */
const HOP_FIELD_FALLBACK_LABEL: Record<string, string> = {
  connectionId: "Connection",
  host: "Host",
  port: "Port",
  username: "Username",
  authMethod: "Authentication method",
  keyPath: "SSH key",
};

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
  const { code, message, authFailure, jumpHost } = parseBackendError(error);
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
  // A failure at a jump host names the hop and points at its fields (#8889).
  if (jumpHost) {
    return classifyJumpHostFailure(jumpHost, connectionErrorKindFromCode(code), message, settings);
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
    // The editor tries again with its Test button, not the overlay's Retry (#9890).
    retryLabel: t("connection.verb.test"),
  });
  return {
    heading: testFailureHeading(kind, headingInputs(typeId, settings, authMethod)),
    hint: hint?.text ?? null,
    command: hint?.command ?? null,
    // A test's key or certificate review also ends this way when nobody
    // answered it, so the backend's words, which say which, stay available.
    raw: message,
    fields: kind === "other" ? [] : editFieldsForFailure(kind, family, settings),
  };
}

/**
 * A connect that failed at a jump host (#8889): headed with that hop, the hint
 * for its kind with the hop's own key and method, and "Go to …" on the hop's
 * field — its connection picker when the hop references a saved connection.
 * A hop's rejected sign-in never carries the `auth_failed` code (that would
 * discard the target's saved credential), so `authRejected` says it. The
 * editor's Test and the terminal's connect overlay (#8925) both use it;
 * `codeKind` is the kind from the failure's code, `settings` the connection's
 * settings with its `proxyJump` chain.
 */
export function classifyJumpHostFailure(
  jumpHost: JumpHostFailure,
  codeKind: ConnectionErrorKind,
  message: string,
  settings: Record<string, unknown>
): TestFailure {
  const index = jumpHost.hop;
  const hops = hopsOf(settings);
  const hop = hops[index] ?? {};
  const total = Math.max(hops.length, index + 1);
  const kind: ConnectionErrorKind = jumpHost.authRejected ? "auth" : codeKind;
  const authMethod = text(hop, "authMethod");
  const hint = connectionErrorHint("ssh", kind, getPlatform(), {
    keyPath: text(hop, "keyPath"),
    authMethod,
  });
  const where = `${hopLabelPrefix(index, total)} ${jumpHost.host}:${jumpHost.port}`;
  const key = hopEditFieldForFailure(kind);
  const field = key && hopConnectionId(hop) ? "connectionId" : key;
  const fieldId =
    field === "connectionId"
      ? `jump-host-connection-${index}`
      : field && hopFieldTestId(index, field);
  return {
    heading: hopFailureHeading(kind, where, authMethod),
    hint: hint?.text ?? null,
    command: hint?.command ?? null,
    raw: message,
    fields: fieldId ? [fieldId] : [],
    ...(field && { hop: { index, total, field } }),
  };
}

/**
 * The heading of a Test that failed at the jump host `where` ("Jump host
 * bastion:22", "Hop 2 inner:22", #8889): "… refused the connection", else
 * the target's heading "at" the hop — "Sign-in rejected at jump host
 * bastion:22", worded like every other rejected sign-in (#10095).
 */
function hopFailureHeading(kind: ConnectionErrorKind, where: string, authMethod?: string): string {
  switch (kind) {
    case "refused":
      return `${where} refused the connection`;
    case "timeout":
      return `${where} timed out`;
    case "dns":
      return `${where} not found`;
    case "unreachable":
      return `${where} is unreachable`;
    default: {
      const heading = testFailureHeading(kind, headingInputs("ssh", {}, authMethod));
      return `${heading} at ${where.charAt(0).toLowerCase()}${where.slice(1)}`;
    }
  }
}

/**
 * What the connect overlay heads a failure with (#9118): the backend family,
 * whether the session starts a shell, the container runtime and image, the
 * serial port and the sign-in method — read from the form's `settings` the
 * way the overlay reads them from a tab's config ({@link connectOverlayIdentity}),
 * so a Test and a connect of the same connection get the same heading.
 */
interface HeadingInputs {
  family: BackendFamily;
  startsShell: boolean;
  containerRuntime?: string;
  serialPort?: string;
  authMethod?: string;
  image?: string;
  /** A stopped Compose service is headed as a service (#9503). */
  composeService?: string;
}

/** The {@link HeadingInputs} of a Test of `typeId` with `settings`. */
function headingInputs(
  typeId: string,
  settings: Record<string, unknown>,
  authMethod?: string
): HeadingInputs {
  const config = { type: typeId, config: settings };
  const identity = connectOverlayIdentity(config);
  return {
    family: backendFamilyFromSessionType(typeId),
    startsShell: startsAShell(identity.sessionType, identity.containerName !== undefined),
    containerRuntime: identity.containerRuntime,
    serialPort: identity.serialPort,
    authMethod,
    image: containerImageOf(config),
    composeService: identity.composeService,
  };
}

/**
 * The heading of a failed Test: the connect overlay's (#5183), built by the
 * same `connectionErrorHeading` with the same inputs (#9118) — a busy serial
 * port says "/dev/ttyUSB1 is in use" in both, and a rejected sign-in reads
 * "Sign-in rejected" on both (#10095) — except an unaccepted host key or
 * certificate does not claim the user rejected it — a review left unanswered
 * ends the same way (#6645). A
 * failure without a heading of its own takes the shared connection-state word
 * (#6159), like every other surface.
 */
function testFailureHeading(kind: ConnectionErrorKind, inputs: HeadingInputs): string {
  switch (kind) {
    case "host-key-rejected":
      return inputs.family === "rdp" ? "Certificate not accepted" : "Host key not accepted";
    case "timeout":
      return restingConnectHeading("timeout", kind);
    default:
      return (
        connectionErrorHeading(
          kind,
          inputs.family,
          inputs.startsShell,
          inputs.containerRuntime,
          inputs.serialPort,
          inputs.authMethod,
          inputs.image,
          inputs.composeService
        ) ?? connectionStateHeading("failed")
      );
  }
}
