/**
 * Structured, per-backend mapping from a connection-failure *situation* to the
 * user-facing hint shown on the terminal connection overlay.
 *
 * ## Why this exists (#2088)
 *
 * User-facing hints used to be ad-hoc strings inlined at the render site, which
 * let a hint written for one backend surface on an unrelated one. The reported
 * case: an **SSH** connect timeout showed *"Check that the host is reachable and
 * the agent binary is installed."* — an **agent**-connection hint that is wrong
 * on the SSH path (and, in fact, wrong on *every* path: a timeout means the
 * connection was never established, so the remote agent binary — which only
 * matters *after* the transport connects — cannot be the cause).
 *
 * Routing hints through this table gives a single reviewable place where each
 * hint is visibly tied to the backend family and situation that raises it, so a
 * hint can no longer be silently attached to the wrong backend. New backends or
 * situations extend the table rather than adding another inline string.
 *
 * ## Structured selection
 *
 * The hint is chosen from `(backend family, error kind)` only. The kind comes
 * from the backend's locale-independent error code — never from matching the
 * human message, which is English today and OS-localized for serial errors —
 * and the copy is resolved through the i18n catalog (`@/i18n/catalog`).
 */

import { t, tf, type MessageId } from "@/i18n/catalog";
import type { IpcErrorCode } from "@/types/generated/IpcErrorCode";
import type { SshAuthFailure } from "@/types/generated/SshAuthFailure";
import type { Platform } from "@/utils/platform";
import { sshAgentStartCommand } from "@/utils/sshAgentSetup";

/**
 * Backend families we tailor connection-failure guidance for. Derived from a
 * tab's effective `sessionType` (the inner session type for remote/agent-hosted
 * tabs, the connection type for direct ones). `unknown` is the safe default —
 * its guidance is correct for any backend and never names a backend-specific
 * component.
 */
export type BackendFamily =
  | "ssh"
  | "telnet"
  | "serial"
  | "docker"
  | "local"
  | "rdp"
  | "vnc"
  | "ftp"
  | "wsl"
  | "unknown";

/**
 * The typed category of a connection failure, derived **only** from the
 * backend's locale-independent error code — never from the human
 * message text, which is English today and OS-localized for serial errors.
 * `other` is every failure without a curated category.
 */
export type ConnectionErrorKind =
  | "auth"
  | "auth-passphrase"
  | "auth-method"
  | "agent-auth"
  | "timeout"
  | "not-found"
  | "permission"
  | "busy"
  | "refused"
  | "unreachable"
  | "dns"
  | "host-key-rejected"
  | "host-key-revoked"
  | "not-running"
  | "runtime-unavailable"
  | "key-unusable"
  | "key-missing"
  | "no-common-algorithm"
  | "proxy-failed"
  | "shell-refused"
  | "tls-failed"
  | "helper-unavailable"
  | "security-unsupported"
  | "image-unavailable"
  | "user-not-found"
  | "other";

/**
 * Backend error codes (the ts-rs-generated {@link IpcErrorCode} slugs carried
 * on the IPC envelope) that name a connection-failure kind.
 */
const CODE_TO_KIND: Partial<Record<IpcErrorCode, Exclude<ConnectionErrorKind, "other">>> = {
  auth_failed: "auth",
  agent_auth_failed: "agent-auth",
  timeout: "timeout",
  not_found: "not-found",
  permission_denied: "permission",
  busy: "busy",
  // TCP connect categories (#5183).
  refused: "refused",
  unreachable: "unreachable",
  dns: "dns",
  // An attended connect only gets this when the user rejected the key — or an
  // RDP server's certificate — in the trust prompt (#5185, #6590); an
  // unattended refusal never opens a tab.
  host_key_untrusted: "host-key-rejected",
  // A host key marked `@revoked` in known_hosts, refused without a prompt
  // (#7818): not the user's reject, and no review of the key can help.
  host_key_revoked: "host-key-revoked",
  // A stopped attach target, and an unreachable Docker / Podman (#6588).
  not_running: "not-running",
  runtime_unavailable: "runtime-unavailable",
  // An unusable SSH key, no shared SSH algorithm, a refusing proxy and a
  // refused shell (#6589).
  key_unusable: "key-unusable",
  // A key file that does not exist (#7900).
  key_missing: "key-missing",
  no_common_algorithm: "no-common-algorithm",
  proxy_failed: "proxy-failed",
  shell_refused: "shell-refused",
  // A failed TLS handshake, a missing or damaged RDP helper and a server
  // offering no usable security type (#6590).
  tls_failed: "tls-failed",
  helper_unavailable: "helper-unavailable",
  security_unsupported: "security-unsupported",
  // A container image the runtime could not get (#8754).
  image_unavailable: "image-unavailable",
  // A WSL / Docker shell user the target does not have (#9507).
  user_not_found: "user-not-found",
};

/**
 * Network failure kinds whose remedy is usually a corrected host or port, so
 * the overlay offers **Edit connection** and tucks the OS-level detail behind a
 * disclosure (#5183).
 */
const NETWORK_KINDS: ReadonlySet<ConnectionErrorKind> = new Set(["refused", "unreachable", "dns"]);

/** Whether `kind` is a TCP connect category (refused / unreachable / DNS). */
export function isNetworkErrorKind(kind: ConnectionErrorKind): boolean {
  return NETWORK_KINDS.has(kind);
}

/**
 * Failure kinds a retry can never fix, so the failure screen offers no
 * **Retry** (#6590): a missing or damaged RDP helper needs a reinstall, and a
 * host key revoked in known_hosts is refused on every attempt (#7818).
 */
const NOT_RETRYABLE_KINDS: ReadonlySet<ConnectionErrorKind> = new Set([
  "helper-unavailable",
  "host-key-revoked",
]);

/** Whether the failure screen hides **Retry** for `kind` (#6590). */
export function isRetryableErrorKind(kind: ConnectionErrorKind): boolean {
  return !NOT_RETRYABLE_KINDS.has(kind);
}

/**
 * Whether **Edit connection** can fix a failure of `kind` (#6590): not a
 * missing or damaged RDP helper, which is about termiHub, not the connection.
 */
export function isEditableErrorKind(kind: ConnectionErrorKind): boolean {
  return kind !== "helper-unavailable";
}

/**
 * The hint for a WSL distribution that is not installed (#6991): it names
 * the distribution and the two ways out — pick an installed one, or install
 * this one.
 */
function wslDistributionHint(context: ConnectionErrorHintContext): ConnectionErrorHint {
  const name = context.distribution?.trim();
  return name
    ? {
        text: tf("connection.hint.notFound.wslNamed", { name }),
        command: `wsl --install -d ${name}`,
      }
    : { text: t("connection.hint.notFound.wsl") };
}

/**
 * The hint for a shell user the target does not have (#9507): names the user
 * and the distribution or container, then points at the User setting.
 */
function shellUserHint(
  family: BackendFamily,
  context: ConnectionErrorHintContext
): ConnectionErrorHint {
  const user = context.shellUser?.trim();
  const distribution = context.distribution?.trim();
  if (family === "wsl" && user && distribution) {
    return { text: tf("connection.hint.userNotFound.wslNamed", { user, distribution }) };
  }
  if (family === "docker" && user) {
    return { text: tf("connection.hint.userNotFound.dockerNamed", { user }) };
  }
  return { text: t("connection.hint.userNotFound") };
}

/** Whether a rejected trust decision on `family` was about a certificate, not an SSH host key. */
function rejectsCertificate(family: BackendFamily): boolean {
  return family === "rdp" || family === "vnc";
}

/**
 * Whether the failure screen drops the raw error box for `kind`, because its
 * heading and one-line hint already say everything the message does (#5662).
 * A rejected host key is the user's own decision: "You rejected the host key"
 * plus one line on what to do next, not the same fact three times.
 */
export function isSelfExplainingErrorKind(kind: ConnectionErrorKind): boolean {
  return kind === "host-key-rejected";
}

/**
 * Failure kinds whose curated hint already says what is wrong and what to do,
 * so the failure screen leads with it and keeps the raw technical text behind
 * "Details" (#6588) — as for a network failure (#5183).
 */
const HINT_LED_KINDS: ReadonlySet<ConnectionErrorKind> = new Set([
  // A missing container or serial port: the heading names it and the hint
  // says what to check, so the raw 404 / OS text goes behind Details (#6631).
  "not-found",
  "not-running",
  "runtime-unavailable",
  // The key path, russh's algorithm lists, the proxy's reply and the
  // server's channel refusal are technical; the hint says what to do (#6589).
  "key-unusable",
  "key-missing",
  "no-common-algorithm",
  "proxy-failed",
  "shell-refused",
  // The TLS library's words, the helper's path and build instructions, and
  // the server's security offer are technical; the hint says what to do
  // (#6590).
  "tls-failed",
  "helper-unavailable",
  "security-unsupported",
  // The hint says what a revoked key means and what to do; the backend's
  // sentence stays behind Details (#7818).
  "host-key-revoked",
  // "Timed out" and its hint say it already; "Connection timed out after
  // 30s" goes behind Details (#7900).
  "timeout",
  // The heading names the image and the hint says what to check; the
  // engine's pull error goes behind Details (#8754).
  "image-unavailable",
  // The heading names the method and the hint what the server accepts; the
  // backend's sentence goes behind Details (#8842).
  "auth-method",
  // The hint names the user and the User setting; the backend's sentence
  // goes behind Details (#9507).
  "user-not-found",
]);

/**
 * Kinds that lead with their hint on one backend family only (#8754): a
 * serial port the OS will not open, whose hint is the dialout command on
 * Linux. A local shell's permission failure keeps its own layout.
 */
const FAMILY_HINT_LED_KINDS: Partial<Record<BackendFamily, ReadonlySet<ConnectionErrorKind>>> = {
  serial: new Set(["permission"]),
};

/**
 * Whether the failure screen shows the raw error only behind "Details" for
 * `kind`, given the `hint` it resolved: network kinds always; a missing or
 * stopped target or an unavailable runtime when a hint exists (#6588, #6631);
 * a serial permission failure on the `serial` family (#8754).
 */
export function isHintLedErrorKind(
  kind: ConnectionErrorKind,
  hint: ConnectionErrorHint | null,
  family: BackendFamily = "unknown"
): boolean {
  if (isNetworkErrorKind(kind)) return true;
  const led = HINT_LED_KINDS.has(kind) || FAMILY_HINT_LED_KINDS[family]?.has(kind) === true;
  return led && hint !== null;
}

/**
 * Whether a session of `sessionType` starts a shell rather than connecting
 * to something (#6757): a local shell, a WSL distribution's shell, and a
 * shell exec'd into an existing Docker container (`dockerExec`). Their
 * start failures are headed "Couldn't start the shell".
 */
export function startsAShell(sessionType: string, dockerExec = false): boolean {
  return (
    sessionType === "local" || sessionType === "wsl" || (sessionType === "docker" && dockerExec)
  );
}

/** Shell-start failure kinds headed "Couldn't start the shell" (#6749). */
const LOCAL_START_KINDS: ReadonlySet<ConnectionErrorKind> = new Set([
  "not-found",
  "permission",
  // The shell's user does not exist in the distribution or container (#9507).
  "user-not-found",
  "other",
]);

/**
 * The headline the failure screen shows for `kind` on a backend `family`, or
 * `null` for the generic "Connection failed" (#5183). A missing target names
 * itself only where the backend says what is missing: a container or a serial
 * port (#6631). A session that starts a shell (`startsShell`, see
 * {@link startsAShell}) says it could not start the shell (#6749, #6757).
 * A busy serial port, and one the OS will not open, names itself when
 * `serialPort` is known (#7109, #8754).
 * A rejected sign-in names itself too (#8465): a key the SSH server refused
 * (`authMethod` `"key"`) apart from a rejected password or login.
 * An image the runtime could not get names the `image` when known (#8754).
 * A stopped Compose service (`composeService` set) is headed as a service,
 * not a container (#9503).
 */
export function connectionErrorHeading(
  kind: ConnectionErrorKind,
  family: BackendFamily = "unknown",
  startsShell: boolean = family === "local",
  containerRuntime?: string,
  serialPort?: string,
  authMethod?: string,
  image?: string,
  composeService?: string
): string | null {
  // A shell is started, not connected to (#6749). A missing container still
  // names itself (#6631), as does a missing WSL distribution (#6991).
  const targetMissing = (family === "docker" || family === "wsl") && kind === "not-found";
  if (startsShell && LOCAL_START_KINDS.has(kind) && !targetMissing) {
    return t("connection.heading.shellStart");
  }
  switch (kind) {
    case "not-found":
      if (family === "docker") return t("connection.heading.notFound.docker");
      if (family === "wsl") return t("connection.heading.notFound.wsl");
      return family === "serial" ? t("connection.heading.notFound.serial") : null;
    case "busy":
      if (family !== "serial") return null;
      return serialPort?.trim()
        ? tf("connection.heading.busy.serialNamed", { port: serialPort.trim() })
        : t("connection.heading.busy.serial");
    case "permission":
      // A serial port the OS will not open (#8754); a local shell's is
      // headed above as a shell that could not start.
      if (family !== "serial") return null;
      return serialPort?.trim()
        ? tf("connection.heading.permission.serialNamed", { port: serialPort.trim() })
        : t("connection.heading.permission.serial");
    case "image-unavailable":
      return image?.trim()
        ? tf("connection.heading.imageUnavailableNamed", { image: image.trim() })
        : t("connection.heading.imageUnavailable");
    case "auth":
      // Only SSH signs in with a key; the hint says which key (#7075).
      return family === "ssh" && authMethod === "key"
        ? t("connection.heading.auth.key")
        : t("connection.heading.auth");
    // The passphrase does not unlock the key (#8841).
    case "auth-passphrase":
      return t("connection.heading.auth.passphrase");
    // The server does not accept the sign-in method at all (#8842).
    case "auth-method":
      if (authMethod === "password") return t("connection.heading.auth.methodPassword");
      if (authMethod === "key" || authMethod === "agent") {
        return t("connection.heading.auth.methodKey");
      }
      return t("connection.heading.auth.method");
    case "refused":
      return t("connection.heading.refused");
    case "unreachable":
      return t("connection.heading.unreachable");
    case "dns":
      return t("connection.heading.dns");
    case "host-key-rejected":
      // An RDP server's certificate is rejected in the same kind of prompt
      // (#6590).
      return rejectsCertificate(family)
        ? t("connection.heading.certificateRejected")
        : t("connection.heading.hostKeyRejected");
    case "host-key-revoked":
      return t("connection.heading.hostKeyRevoked");
    // Only the container backend raises these today (#6588).
    case "not-running":
      return composeService?.trim()
        ? t("connection.heading.notRunning.composeService")
        : t("connection.heading.notRunning");
    case "runtime-unavailable":
      // Named after the runtime the connection uses (#6993).
      return family === "docker"
        ? runtimeUnavailableHeading(containerRuntime)
        : t("connection.heading.runtimeUnavailable");
    // SSH key, algorithm, proxy and shell failures (#6589).
    case "key-unusable":
      return t("connection.heading.keyUnusable");
    case "key-missing":
      return t("connection.heading.keyMissing");
    case "no-common-algorithm":
      return t("connection.heading.noCommonAlgorithm");
    case "proxy-failed":
      return t("connection.heading.proxyFailed");
    case "shell-refused":
      return t("connection.heading.shellRefused");
    // Remote-desktop TLS, helper and security-type failures (#6590).
    case "tls-failed":
      return t("connection.heading.tlsFailed");
    case "helper-unavailable":
      return t("connection.heading.helperUnavailable");
    case "security-unsupported":
      return t("connection.heading.securityUnsupported");
    default:
      return null;
  }
}

/**
 * The failure screen of a serial tab whose port another termiHub tab already
 * has open (#7109): a heading naming that tab and a hint pointing at
 * **Switch to tab**. `retryLabel` names the surface's retry button (#9890).
 */
export function serialPortInTabCopy(
  holderTitle: string,
  retryLabel?: string
): {
  heading: string;
  hint: ConnectionErrorHint;
} {
  return {
    heading: tf("connection.heading.busy.serialTab", { title: holderTitle }),
    hint: { text: tf("connection.hint.busy.serialTab", retryAction(retryLabel)) },
  };
}

/**
 * The container runtime a Docker connection's `runtime` setting selects
 * (#6993): `docker`, `podman`, or `auto` (detect) for anything else.
 */
export type ContainerRuntimeChoice = "docker" | "podman" | "auto";

/** The {@link ContainerRuntimeChoice} of a Docker connection's `runtime` setting. */
export function containerRuntimeChoice(runtime: string | undefined): ContainerRuntimeChoice {
  return runtime === "docker" || runtime === "podman" ? runtime : "auto";
}

/**
 * The heading for an unreachable container runtime, naming the runtime the
 * connection uses (#6993): "Docker is not running", "Podman is not running",
 * or, when the connection detects it, "Docker or Podman is not running".
 */
export function runtimeUnavailableHeading(runtime: string | undefined): string {
  switch (containerRuntimeChoice(runtime)) {
    case "docker":
      return t("connection.heading.runtimeUnavailable");
    case "podman":
      return t("connection.heading.runtimeUnavailable.podman");
    case "auto":
      return t("connection.heading.runtimeUnavailable.auto");
  }
}

/** Starts Podman's virtual machine, where Podman runs in one (#6993). */
export const PODMAN_MACHINE_START_COMMAND = "podman machine start";

/**
 * The hint for an unreachable container runtime (#6993). On macOS and
 * Windows Podman runs in a virtual machine, so a Podman (or detected)
 * runtime gets the `podman machine start` command there.
 */
function runtimeUnavailableHint(
  runtime: string | undefined,
  platform: Platform
): ConnectionErrorHint {
  const machine = platform === "macos" || platform === "windows";
  switch (containerRuntimeChoice(runtime)) {
    case "docker":
      return { text: t("connection.hint.runtimeUnavailable.docker") };
    case "podman":
      return machine
        ? {
            text: t("connection.hint.runtimeUnavailable.podmanMachine"),
            command: PODMAN_MACHINE_START_COMMAND,
          }
        : { text: t("connection.hint.runtimeUnavailable.podman") };
    case "auto":
      return machine
        ? {
            text: t("connection.hint.runtimeUnavailable.autoMachine"),
            command: PODMAN_MACHINE_START_COMMAND,
          }
        : { text: t("connection.hint.runtimeUnavailable.auto") };
  }
}

/** The command that signs in to a registry with the connection's runtime (#8754). */
function registryLoginCommand(runtime: string | undefined): string {
  switch (containerRuntimeChoice(runtime)) {
    case "docker":
      return "docker login";
    case "podman":
      return "podman login";
    case "auto":
      return "docker login or podman login";
  }
}

/**
 * The timeout hint for a container connection, naming the runtime it uses
 * (#8754), as {@link runtimeUnavailableHint} does.
 */
function containerTimeoutHint(runtime: string | undefined): MessageId {
  switch (containerRuntimeChoice(runtime)) {
    case "docker":
      return "connection.hint.timeout.docker";
    case "podman":
      return "connection.hint.timeout.podman";
    case "auto":
      return "connection.hint.timeout.dockerOrPodman";
  }
}

/**
 * The timeout hint for a WSL distribution that did not start in time
 * (#8754): a first start can be slow, and starting it by hand shows why it
 * stalls. WSL has no shell setting, so the local shell's advice never fits.
 */
function wslTimeoutHint(context: ConnectionErrorHintContext): ConnectionErrorHint {
  const name = context.distribution?.trim();
  return {
    text: tf("connection.hint.timeout.wsl", retryAction(context.retryLabel)),
    command: name ? `wsl -d ${name}` : "wsl",
  };
}

/**
 * Map a backend error code (as returned by `parseBackendError(err).code`) to
 * its {@link ConnectionErrorKind}. An absent or unrecognised code is `other`.
 * An SSH auth failure's `authFailure` cause (#8841, #8842) refines `auth`: a
 * passphrase that does not unlock the key is `auth-passphrase`, a method the
 * server does not accept `auth-method`; a refused key stays `auth`.
 */
export function connectionErrorKindFromCode(
  code: string | undefined,
  authFailure?: SshAuthFailure
): ConnectionErrorKind {
  if (!code) return "other";
  const kind = CODE_TO_KIND[code as IpcErrorCode] ?? "other";
  if (kind !== "auth" || !authFailure) return kind;
  switch (authFailure.reason) {
    case "passphraseWrong":
      return "auth-passphrase";
    case "methodNotOffered":
      return "auth-method";
    default:
      return kind;
  }
}

/** Whether `kind` is a rejected sign-in a new secret can fix (#8841). */
export function isSecretRejectionKind(kind: ConnectionErrorKind): boolean {
  return kind === "auth" || kind === "auth-passphrase";
}

/** The plain name of each SSH sign-in method (#8842). */
const AUTH_METHOD_NAMES: Readonly<Record<string, MessageId>> = {
  publickey: "auth.method.publickey",
  password: "auth.method.password",
  "keyboard-interactive": "auth.method.keyboardInteractive",
  hostbased: "auth.method.hostbased",
  "gssapi-with-mic": "auth.method.gssapi",
};

/**
 * The plain names of SSH sign-in methods, comma-separated (#8842):
 * "public key, password". An unknown method keeps its SSH name.
 */
export function authMethodNames(methods: readonly string[]): string {
  return methods
    .map((method) => {
      const id = AUTH_METHOD_NAMES[method];
      return id ? t(id) : method;
    })
    .join(", ");
}

/** The file name of a key path, for a hint that names the key (#8841). */
function keyFileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/**
 * Map a tab's effective `sessionType` string to a {@link BackendFamily}.
 * Anything unrecognised (including the empty string used for agent-transport
 * tabs with no inner session type) maps to `unknown`, which yields a generic,
 * always-correct reachability hint.
 */
export function backendFamilyFromSessionType(sessionType: string): BackendFamily {
  switch (sessionType) {
    case "ssh":
      return "ssh";
    case "telnet":
      return "telnet";
    case "serial":
      return "serial";
    case "docker":
      return "docker";
    case "local":
      return "local";
    case "rdp":
      return "rdp";
    case "vnc":
      return "vnc";
    case "ftp":
      return "ftp";
    case "wsl":
      return "wsl";
    default:
      return "unknown";
  }
}

/**
 * Per-backend timeout guidance. Every entry describes reachability/handshake
 * causes appropriate to that backend and deliberately never mentions the remote
 * agent binary — a timeout means the transport never connected, so the agent
 * binary cannot be the cause (#2088).
 */
const TIMEOUT_HINTS: Record<BackendFamily, MessageId> = {
  ssh: "connection.hint.timeout.ssh",
  telnet: "connection.hint.timeout.telnet",
  serial: "connection.hint.timeout.serial",
  docker: "connection.hint.timeout.docker",
  local: "connection.hint.timeout.local",
  rdp: "connection.hint.timeout.rdp",
  vnc: "connection.hint.timeout.vnc",
  // An FTP timeout has the generic reachability causes.
  ftp: "connection.hint.timeout.unknown",
  // A WSL distribution has its own hint with a command (#8754); this entry
  // is the copy without it.
  wsl: "connection.hint.timeout.wsl",
  unknown: "connection.hint.timeout.unknown",
};

/** The Linux fix for a serial permission error: join the dialout group. */
const SERIAL_DIALOUT_COMMAND = "sudo usermod -aG dialout $USER";

/**
 * What the failure screen knows about the connection beyond its family, for
 * hints that can name it (#6589).
 */
export interface ConnectionErrorHintContext {
  /** The SSH key path the connection uses, as configured. */
  keyPath?: string;
  /** The existing container a Docker connection attaches to, as configured (#6631). */
  containerName?: string;
  /** The Compose service (`project/service`) a Docker connection attaches to (#9503). */
  composeService?: string;
  /** A Docker connection's `runtime` setting: docker, podman or auto (#6993). */
  containerRuntime?: string;
  /** The shell a local connection starts, when it names one (#6749). */
  shellProgram?: string;
  /** The distribution a WSL connection starts (#6991). */
  distribution?: string;
  /** The user a WSL or Docker shell is set to run as (#9507). */
  shellUser?: string;
  /** The tab was opened from a saved connection, so it has settings to edit (#6749). */
  savedConnection?: boolean;
  /** How an SSH connection signs in (`password`, `key`, …): a key gets its own hint (#7075). */
  authMethod?: string;
  /**
   * An RDP connection's Security setting (`auto`, `nla`, `tls`): a refused
   * security negotiation says what to set instead (#7108).
   */
  securityMode?: string;
  /**
   * The sign-in methods an SSH server said it accepts (#8842), by their SSH
   * names (`publickey`, `password`, …), for an `auth-method` failure.
   */
  acceptedAuthMethods?: readonly string[];
  /**
   * The label of the button that tries again where the hint is shown (#9890):
   * the connect overlay's Retry by default, the connection editor's Test.
   */
  retryLabel?: string;
}

/**
 * The hint of a rejected SSH sign-in by the connection's method (#7075,
 * #10095): each names only what that method signs in with. An unknown method
 * keeps the general "password or key" line.
 */
const SSH_AUTH_HINTS: Partial<Record<string, MessageId>> = {
  key: "connection.hint.auth.sshKey",
  password: "connection.hint.auth.sshPassword",
  agent: "connection.hint.auth.sshAgent",
  "keyboard-interactive": "connection.hint.auth.sshKeyboard",
};

/** The surface's retry button a hint names: Retry unless `label` says otherwise (#9890). */
function retryAction(label: string | undefined): { action: string } {
  return { action: label ?? t("connection.verb.retry") };
}

/**
 * The hint for a local shell that cannot start (#6749): what is wrong with
 * the program, then where to fix it — the connection's Shell setting, the
 * default shell in Settings, or the path of an unsaved terminal's shell.
 */
function localShellHint(
  kind: "not-found" | "permission",
  context: ConnectionErrorHintContext
): ConnectionErrorHint {
  const named = context.shellProgram?.trim();
  const program = named || t("connection.hint.shellProgram.default");
  const what = tf(
    kind === "not-found" ? "connection.hint.notFound.local" : "connection.hint.permission.local",
    { program }
  );
  const fix = !named
    ? "connection.hint.shellFix.default"
    : context.savedConnection
      ? "connection.hint.shellFix.connection"
      : "connection.hint.shellFix.named";
  return { text: `${what} ${t(fix)}` };
}

/**
 * Whether a local shell's start failure is fixed in Settings ▸ General ▸
 * Default shell (#6757): the shell is the default one, or an unsaved terminal
 * started it, so there is no connection whose Shell setting to edit.
 */
export function shellFixInSettings(
  family: BackendFamily,
  kind: ConnectionErrorKind,
  context: ConnectionErrorHintContext = {}
): boolean {
  if (family !== "local" || (kind !== "not-found" && kind !== "permission")) return false;
  return !context.shellProgram?.trim() || !context.savedConnection;
}

/** The placeholder the re-encrypt command shows when the key path is unknown. */
const KEY_FILE_PLACEHOLDER = "<key file>";

/**
 * `path` as one shell word: unchanged when no shell would split or expand it,
 * else double-quoted — after a leading `~/`, so the home directory still
 * expands (#6589).
 */
function shellWord(path: string): string {
  if (/^[\w@%+=:,./\\~-]+$/.test(path)) return path;
  // eslint-disable-next-line copy/copy-style -- shell quoting for the command, not copy
  if (path.startsWith("~/")) return `~/"${path.slice(2)}"`;
  // eslint-disable-next-line copy/copy-style -- shell quoting for the command, not copy
  return `"${path}"`;
}

/**
 * The command that re-encrypts an SSH key with a cipher termiHub can load —
 * `ssh-keygen -p` rewrites it in the current OpenSSH format (#6589).
 */
export function sshKeyReencryptCommand(keyPath?: string): string {
  const path = keyPath?.trim();
  return `ssh-keygen -p -f ${path ? shellWord(path) : KEY_FILE_PLACEHOLDER}`;
}

/** A resolved, user-facing hint for a connection failure. */
export interface ConnectionErrorHint {
  /** Optional heading for a hint rendered as a panel. */
  title?: string;
  /** The guidance text. */
  text: string;
  /** Optional fix command, rendered with a copy affordance (#1829). */
  command?: string;
}

/**
 * Resolve the hint for a failure `kind` on a backend `family`, or `null` when
 * no curated hint applies. The selection is a pure function of
 * `(family, kind)` (plus the host platform for remediation commands that only
 * exist on one OS); all copy comes from the i18n catalog.
 */
export function connectionErrorHint(
  family: BackendFamily,
  kind: ConnectionErrorKind,
  platform: Platform = "linux",
  context: ConnectionErrorHintContext = {}
): ConnectionErrorHint | null {
  switch (kind) {
    case "timeout":
      if (family === "wsl") return wslTimeoutHint(context);
      if (family === "docker") return { text: t(containerTimeoutHint(context.containerRuntime)) };
      return { text: t(TIMEOUT_HINTS[family]) };
    case "auth":
      // Remote desktops sign in with a password, never a key (#6481).
      if (family === "rdp") return { text: t("connection.hint.auth.rdp") };
      if (family === "vnc") return { text: t("connection.hint.auth.vnc") };
      // Telnet and FTP sign in with a user name and password, never a key (#6485).
      if (family === "telnet") return { text: t("connection.hint.auth.telnet") };
      if (family === "ftp") return { text: t("connection.hint.auth.ftp") };
      // A rejected key is most often one the server does not list yet (#7075).
      if (family === "ssh") {
        const methodHint = SSH_AUTH_HINTS[context.authMethod ?? ""];
        if (methodHint) return { text: t(methodHint) };
      }
      // Credentials only exist on the remote-login backends; SSH may use a key.
      return family === "ssh" || family === "unknown"
        ? { text: t("connection.hint.auth.remote") }
        : null;
    // Only SSH reports these causes (#8841, #8842).
    case "auth-passphrase": {
      if (family !== "ssh" && family !== "unknown") return null;
      const key = context.keyPath?.trim();
      return {
        text: key
          ? tf("connection.hint.auth.passphraseNamed", { key: keyFileName(key) })
          : t("connection.hint.auth.passphrase"),
      };
    }
    case "auth-method":
      if (family !== "ssh" && family !== "unknown") return null;
      return context.acceptedAuthMethods?.length
        ? {
            text: tf("connection.hint.auth.methodAccepts", {
              methods: authMethodNames(context.acceptedAuthMethods),
            }),
          }
        : { text: t("connection.hint.auth.methodNone") };
    case "agent-auth":
      // The ssh-agent remedy is SSH-specific; never leak it onto telnet/serial
      // (#2088).
      return family === "ssh"
        ? {
            title: t("connection.hint.agentAuth.title"),
            text: t("connection.hint.agentAuth.ssh"),
            command: sshAgentStartCommand(platform),
          }
        : null;
    case "not-found":
      if (family === "serial") return { text: t("connection.hint.notFound.serial") };
      if (family === "local") return localShellHint(kind, context);
      if (family === "wsl") return wslDistributionHint(context);
      if (family !== "docker") return null;
      // A missing container or Compose service (#3784). It never says "is
      // running": a stopped container is `not-running` (#6631).
      return context.containerName?.trim()
        ? {
            text: tf("connection.hint.notFound.dockerNamed", {
              name: context.containerName.trim(),
            }),
          }
        : { text: t("connection.hint.notFound.docker") };
    case "permission":
      if (family === "local") return localShellHint(kind, context);
      if (family !== "serial") return null;
      // Only Linux has the dialout group, so only Linux gets the usermod fix
      // (#1831). The heading says it is a permission problem (#8754), so the
      // hint carries no "Permission denied" title of its own.
      return platform === "linux"
        ? { text: t("connection.hint.permission.serial.linux"), command: SERIAL_DIALOUT_COMMAND }
        : {
            text: tf(
              platform === "windows"
                ? "connection.hint.permission.serial.windows"
                : "connection.hint.permission.serial.macos",
              retryAction(context.retryLabel)
            ),
          };
    case "busy":
      return family === "serial"
        ? { text: tf("connection.hint.busy.serial", retryAction(context.retryLabel)) }
        : null;
    // Only the network backends raise these, so the copy is family-neutral.
    case "refused":
      return { text: t("connection.hint.refused") };
    case "unreachable":
      return { text: t("connection.hint.unreachable") };
    case "dns":
      return { text: t("connection.hint.dns") };
    case "host-key-rejected": {
      // SSH has a host key to reject, RDP a server certificate (#6590). The
      // editor (a `retryLabel` is set) has no Review button and is where the
      // host and port are fixed, so it gets its own wording (#10096).
      const editor = context.retryLabel !== undefined;
      if (rejectsCertificate(family)) {
        return editor
          ? {
              text: tf("connection.hint.certificateRejected.test", retryAction(context.retryLabel)),
            }
          : { text: t("connection.hint.certificateRejected") };
      }
      if (family !== "ssh" && family !== "unknown") return null;
      return editor
        ? { text: tf("connection.hint.hostKeyRejected.test", retryAction(context.retryLabel)) }
        : { text: t("connection.hint.hostKeyRejected") };
    }
    case "host-key-revoked":
      // Only an SSH host key is checked against known_hosts (#7818).
      return family === "ssh" || family === "unknown"
        ? { text: t("connection.hint.hostKeyRevoked") }
        : null;
    case "not-running":
      // A stopped container attached to by name (#6588), or a stopped
      // Compose service (#9503); the failure screen offers to start it (#6993).
      if (family !== "docker") return null;
      if (context.composeService?.trim()) {
        return {
          text: tf("connection.hint.notRunning.composeServiceNamed", {
            name: context.composeService.trim(),
          }),
        };
      }
      return context.containerName?.trim()
        ? {
            text: tf("connection.hint.notRunning.dockerNamed", {
              name: context.containerName.trim(),
            }),
          }
        : { text: t("connection.hint.notRunning.docker") };
    case "runtime-unavailable":
      // Only a container runtime is "unavailable"; the copy names the one the
      // connection uses (#6588, #6993).
      return family === "docker"
        ? runtimeUnavailableHint(context.containerRuntime, platform)
        : { text: t("connection.hint.runtimeUnavailable") };
    // Only SSH (and an SSH tunnel) raises these five, so the copy is
    // family-neutral (#6589).
    case "key-unusable": {
      // Without a key path the default keys were tried (#7899): there is no
      // one file to re-encrypt, so no command (#7900).
      const path = context.keyPath?.trim();
      if (!path) return { text: t("connection.hint.keyUnusable.defaults") };
      return {
        text: tf("connection.hint.keyUnusable", { path }),
        command: sshKeyReencryptCommand(path),
      };
    }
    case "key-missing": {
      // A file that is not there cannot be re-encrypted: the hint names the
      // path tried and points at the connection, never at ssh-keygen (#7900).
      const path = context.keyPath?.trim();
      return path
        ? { text: tf("connection.hint.keyMissing", { path }) }
        : { text: t("connection.hint.keyMissing.defaults") };
    }
    case "no-common-algorithm":
      return { text: t("connection.hint.noCommonAlgorithm") };
    case "proxy-failed":
      return { text: t("connection.hint.proxyFailed") };
    case "shell-refused":
      return { text: t("connection.hint.shellRefused") };
    // Only the remote desktops raise these three (#6590).
    case "tls-failed":
      return {
        text: t(family === "vnc" ? "connection.hint.tlsFailed.vnc" : "connection.hint.tlsFailed"),
      };
    case "helper-unavailable":
      return { text: t("connection.hint.helperUnavailable") };
    case "security-unsupported":
      if (family === "rdp") return { text: t(rdpSecurityUnsupportedHint(context.securityMode)) };
      return {
        text: t(
          family === "vnc"
            ? "connection.hint.securityUnsupported.vnc"
            : "connection.hint.securityUnsupported"
        ),
      };
    case "user-not-found":
      return shellUserHint(family, context);
    case "image-unavailable":
      // Only a new-container connect pulls an image (#8754).
      return {
        text: tf("connection.hint.imageUnavailable", {
          login: registryLoginCommand(context.containerRuntime),
          ...retryAction(context.retryLabel),
        }),
      };
    case "other":
      return null;
  }
}

/**
 * The hint for an RDP server that refused the protocols the Security setting
 * offered (#7108). Chosen from the setting, never from the server's words: NLA
 * offers only NLA, so the server does not accept it; TLS offers only TLS, so
 * the server wants NLA; Auto offers both, so the server wants something
 * termiHub cannot speak (its failure code is in "Details").
 */
function rdpSecurityUnsupportedHint(securityMode: string | undefined): MessageId {
  switch (securityMode?.toLowerCase()) {
    case "nla":
      return "connection.hint.securityUnsupported.rdpNla";
    case "tls":
      return "connection.hint.securityUnsupported.rdpTls";
    default:
      return "connection.hint.securityUnsupported.rdp";
  }
}

/**
 * The connection-editor fields **Edit connection** focuses after a failure,
 * most likely first (#6589): the field the kind points at, for the backend
 * family's form. The editor focuses the first one it shows; later entries
 * cover the same setting under another key (an RDP / VNC SSH tunnel's
 * `sshKeyPath`, a Docker connection that names a Compose service or an image
 * instead of an existing container). `settings`, the connection's settings
 * when known, pick the field a rejected sign-in points at (#10256).
 */
export function editFieldsForFailure(
  kind: ConnectionErrorKind,
  family: BackendFamily,
  settings?: Readonly<Record<string, unknown>>
): readonly string[] {
  switch (kind) {
    case "refused":
      return ["port"];
    case "key-unusable":
    case "key-missing":
      return family === "rdp" || family === "vnc"
        ? ["sshKeyPath", "keyPath"]
        : ["keyPath", "sshKeyPath"];
    case "proxy-failed":
      return ["proxyHost", "sshProxyHost"];
    case "auth":
      return authEditFields(settings);
    // The sign-in method the server does not accept (#8842).
    case "auth-method":
      return ["authMethod", "sshAuthMethod"];
    // A passphrase that does not unlock the key: the key may be the wrong one.
    case "auth-passphrase":
      return ["keyPath", "sshKeyPath"];
    case "runtime-unavailable":
      return family === "docker" ? ["runtime"] : defaultEditFields(family);
    // A shell user the target does not have is fixed in the User setting (#9507).
    case "user-not-found":
      return ["user"];
    // An image the runtime could not get is fixed in the Image setting (#8754).
    case "image-unavailable":
      return family === "docker" ? ["image"] : defaultEditFields(family);
    // The CA bundle a VNC connection verifies with (shown only for a custom
    // CA), else its verification mode; an RDP connection's security layer
    // (#6590).
    case "tls-failed":
      if (family === "vnc") return ["tlsCaPath", "tlsVerify"];
      return family === "rdp" ? ["securityMode"] : defaultEditFields(family);
    // A refused RDP security negotiation is fixed in the Security setting
    // (#7108).
    case "security-unsupported":
      return family === "rdp" ? ["securityMode"] : defaultEditFields(family);
    default:
      return defaultEditFields(family);
  }
}

/**
 * The fields a rejected sign-in points at: the user name, unless the
 * connection is known to have none (#10256). Then the password is what the
 * server turned down, as on a VNC server that signs in with a password only;
 * the user name stays next, for a form that shows no Password field.
 */
function authEditFields(settings: Readonly<Record<string, unknown>> | undefined): string[] {
  const username = settings?.username;
  const hasUser = typeof username === "string" && username.trim() !== "";
  return !settings || hasUser
    ? ["username", "sshUsername"]
    : ["password", "username", "sshUsername"];
}

/**
 * The jump-host field a failure at a hop of the chain points at (#8889), by
 * its hop key: the hop refused → its port, a rejected sign-in → its username,
 * an unusable key → its key path, anything about reaching it → its host.
 * `null` when the hop has no field to fix: the connection's own proxy failed
 * (only the first hop is dialled through it, and the proxy is the
 * connection's setting), or the cause is unknown.
 */
export function hopEditFieldForFailure(kind: ConnectionErrorKind): string | null {
  switch (kind) {
    case "refused":
      return "port";
    case "auth":
      return "username";
    case "auth-method":
      return "authMethod";
    case "auth-passphrase":
    case "key-unusable":
    case "key-missing":
      return "keyPath";
    case "proxy-failed":
    case "other":
      return null;
    default:
      return "host";
  }
}

/** The field that names the target of a `family` connection. */
function defaultEditFields(family: BackendFamily): readonly string[] {
  switch (family) {
    case "serial":
      // The serial port's schema key is `port`.
      return ["port"];
    case "docker":
      return DOCKER_TARGET_FIELDS;
    case "local":
      return LOCAL_SHELL_FIELDS;
    case "wsl":
      return ["distribution"];
    default:
      return ["host"];
  }
}

/** A local connection's shell: a custom path when shown, else the shell picker (#6749). */
const LOCAL_SHELL_FIELDS = ["customShellPath", "shell"] as const;

/** A Docker connection's target: an existing container, a Compose service or an image. */
const DOCKER_TARGET_FIELDS = ["existingContainer", "composeService", "image"] as const;
