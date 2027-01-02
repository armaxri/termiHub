import { describe, it, expect } from "vitest";
import {
  backendFamilyFromSessionType,
  connectionErrorHeading,
  serialPortInTabCopy,
  connectionErrorHint,
  connectionErrorKindFromCode,
  editFieldsForFailure,
  sshKeyReencryptCommand,
  isEditableErrorKind,
  isHintLedErrorKind,
  isRetryableErrorKind,
  isNetworkErrorKind,
  isSelfExplainingErrorKind,
  type BackendFamily,
  type ConnectionErrorKind,
  shellFixInSettings,
  startsAShell,
  containerRuntimeChoice,
  runtimeUnavailableHeading,
  PODMAN_MACHINE_START_COMMAND,
  authMethodNames,
  isSecretRejectionKind,
} from "./connectionErrorHints";
import { parseBackendError } from "./backendErrorCode";

const FAMILIES: BackendFamily[] = [
  "ssh",
  "telnet",
  "serial",
  "docker",
  "local",
  "rdp",
  "vnc",
  "ftp",
  "wsl",
  "unknown",
];

/** Resolve just the hint text (or null) for a (family, kind). */
function hintText(family: BackendFamily, kind: ConnectionErrorKind): string | null {
  return connectionErrorHint(family, kind)?.text ?? null;
}

describe("backendFamilyFromSessionType", () => {
  it("maps known session types to their family", () => {
    expect(backendFamilyFromSessionType("ssh")).toBe("ssh");
    expect(backendFamilyFromSessionType("telnet")).toBe("telnet");
    expect(backendFamilyFromSessionType("serial")).toBe("serial");
    expect(backendFamilyFromSessionType("docker")).toBe("docker");
    expect(backendFamilyFromSessionType("local")).toBe("local");
    expect(backendFamilyFromSessionType("rdp")).toBe("rdp");
    expect(backendFamilyFromSessionType("vnc")).toBe("vnc");
    expect(backendFamilyFromSessionType("ftp")).toBe("ftp");
    expect(backendFamilyFromSessionType("wsl")).toBe("wsl");
  });

  it("falls back to 'unknown' for empty or unrecognised types", () => {
    expect(backendFamilyFromSessionType("")).toBe("unknown");
    expect(backendFamilyFromSessionType("something-new")).toBe("unknown");
  });
});

describe("connectionErrorHint — timeout", () => {
  const families = FAMILIES;

  it("returns a hint for every backend family", () => {
    for (const family of families) {
      expect(hintText(family, "timeout")).toBeTruthy();
    }
  });

  // #2088: a timeout means the transport never connected, so no timeout hint may
  // ever blame the remote agent binary — the exact wording that leaked onto the
  // SSH path in the reported bug.
  it("never mentions the agent binary on any backend", () => {
    for (const family of families) {
      expect(hintText(family, "timeout")).not.toMatch(/agent binary/i);
    }
  });

  it("gives SSH an SSH-appropriate, reachability-focused hint", () => {
    const hint = hintText("ssh", "timeout") ?? "";
    expect(hint).toMatch(/ssh/i);
    expect(hint).toMatch(/reachable/i);
    expect(hint).not.toMatch(/agent binary/i);
  });

  it("gives serial device-oriented guidance, not host reachability", () => {
    const hint = hintText("serial", "timeout") ?? "";
    expect(hint).toMatch(/serial|device|baud/i);
  });

  it("gives docker container guidance", () => {
    expect(hintText("docker", "timeout") ?? "").toMatch(/docker|container/i);
  });

  // #6481: a remote desktop that hangs while signing in points at its security settings.
  it("gives RDP reachability and security-layer guidance, VNC a server check", () => {
    expect(hintText("rdp", "timeout")).toMatch(/reachable/i);
    expect(hintText("rdp", "timeout")).toMatch(/NLA/);
    expect(hintText("vnc", "timeout")).toMatch(/VNC server/);
  });
});

describe("connectionErrorHint — auth (#6481)", () => {
  it("never mentions a key for a remote desktop", () => {
    for (const family of ["rdp", "vnc"] as const) {
      expect(hintText(family, "auth")).not.toMatch(/\bkey\b/i);
      expect(hintText(family, "timeout")).not.toMatch(/\bkey\b/i);
    }
  });

  it("asks RDP for the user name, domain and password", () => {
    expect(hintText("rdp", "auth")).toBe(
      "The server rejected the sign-in. Check the user name, domain and password."
    );
  });

  it("keeps the key for SSH", () => {
    expect(hintText("ssh", "auth")).toMatch(/key/);
  });

  // #7075: a rejected key names its likely cause; password auth keeps the
  // general line.
  it("tells SSH key auth to check authorized_keys", () => {
    const keyHint = connectionErrorHint("ssh", "auth", "linux", { authMethod: "key" })?.text;
    expect(keyHint).toBe(
      "The server did not accept the key. Check that its public key is in the server's ~/.ssh/authorized_keys for this user."
    );
  });

  // #10095: a rejected SSH sign-in names only what its method signs in with.
  it("asks SSH password auth for the user name and password only", () => {
    expect(connectionErrorHint("ssh", "auth", "linux", { authMethod: "password" })?.text).toBe(
      "The server rejected the sign-in. Check the user name and password."
    );
  });

  it("tells SSH agent auth the agent's keys were not accepted", () => {
    expect(connectionErrorHint("ssh", "auth", "linux", { authMethod: "agent" })?.text).toBe(
      "The server accepted none of the keys in your ssh-agent. Check the user name, and that the key is loaded (ssh-add -l) and listed in the server's ~/.ssh/authorized_keys."
    );
  });

  it("asks SSH keyboard-interactive auth for the user name and answers", () => {
    expect(
      connectionErrorHint("ssh", "auth", "linux", { authMethod: "keyboard-interactive" })?.text
    ).toBe("The server rejected the sign-in. Check the user name and the answers you gave.");
  });

  it("keeps the general SSH line when the method is unknown", () => {
    expect(connectionErrorHint("ssh", "auth", "linux", {})?.text).toBe(
      "The server rejected the sign-in. Check the user name, password or key."
    );
    expect(connectionErrorHint("ssh", "auth", "linux", { authMethod: "gssapi" })?.text).toBe(
      "The server rejected the sign-in. Check the user name, password or key."
    );
  });

  it("gives the key hint only to SSH", () => {
    expect(connectionErrorHint("telnet", "auth", "linux", { authMethod: "key" })?.text).not.toMatch(
      /authorized_keys/
    );
  });

  // #6485: Telnet and FTP sign in with a user name and password only.
  it.each(["telnet", "ftp"] as const)("asks %s for the user name and password, no key", (f) => {
    expect(hintText(f, "auth")).toBe(
      "The server rejected the sign-in. Check the user name and password."
    );
    expect(hintText(f, "auth")).not.toMatch(/\bkey\b/i);
  });
});

describe("connectionErrorKindFromCode", () => {
  it("maps each backend error code to its kind", () => {
    expect(connectionErrorKindFromCode("auth_failed")).toBe("auth");
    expect(connectionErrorKindFromCode("agent_auth_failed")).toBe("agent-auth");
    expect(connectionErrorKindFromCode("timeout")).toBe("timeout");
    expect(connectionErrorKindFromCode("not_found")).toBe("not-found");
    expect(connectionErrorKindFromCode("permission_denied")).toBe("permission");
    expect(connectionErrorKindFromCode("busy")).toBe("busy");
    // TCP connect categories (#5183).
    expect(connectionErrorKindFromCode("refused")).toBe("refused");
    expect(connectionErrorKindFromCode("unreachable")).toBe("unreachable");
    expect(connectionErrorKindFromCode("dns")).toBe("dns");
  });

  it("treats a missing or uncategorised code as 'other'", () => {
    expect(connectionErrorKindFromCode(undefined)).toBe("other");
    expect(connectionErrorKindFromCode("spawn_failed")).toBe("other");
    expect(connectionErrorKindFromCode("connection_failed")).toBe("other");
    // #3959: an agent that never answered is not a connect-transport timeout, so
    // it must not show the "check the host is reachable" timeout hint.
    expect(connectionErrorKindFromCode("agent_timeout")).toBe("other");
    expect(connectionErrorKindFromCode("made_up")).toBe("other");
  });

  // The kind depends only on the code, so a non-English (here German,
  // as a German Windows host would localize it) message still classifies.
  it("classifies a localized message by its code, not its text", () => {
    const parsed = parseBackendError({
      code: "permission_denied",
      message: "Zugriff verweigert auf 'COM3'",
    });
    expect(connectionErrorKindFromCode(parsed.code)).toBe("permission");
    const legacy = parseBackendError("[thub-code:busy] Der Anschluss wird bereits verwendet");
    expect(connectionErrorKindFromCode(legacy.code)).toBe("busy");
  });

  // Conversely, English text that used to trigger a hint by substring match
  // no longer does without the typed code.
  it("ignores hint-like English text without a code", () => {
    for (const message of ["Agent auth failed", "connection timed out", "Permission denied"]) {
      expect(connectionErrorKindFromCode(parseBackendError(message).code)).toBe("other");
    }
  });
});

describe("connectionErrorHint — every kind for every family", () => {
  // The expected presence of a curated hint, per (kind, family). Serial-only
  // device kinds stay on serial; the ssh-agent remedy stays on SSH (#2088).
  const EXPECTED: Record<ConnectionErrorKind, BackendFamily[]> = {
    timeout: FAMILIES,
    auth: ["ssh", "telnet", "rdp", "vnc", "ftp", "unknown"],
    // Only SSH reports a wrong key passphrase or an unoffered method (#8841, #8842).
    "auth-passphrase": ["ssh", "unknown"],
    "auth-method": ["ssh", "unknown"],
    "agent-auth": ["ssh"],
    "not-found": ["serial", "docker", "local", "wsl"],
    permission: ["serial", "local"],
    busy: ["serial"],
    // Only network backends raise these; the copy is family-neutral (#5183).
    refused: FAMILIES,
    unreachable: FAMILIES,
    dns: FAMILIES,
    // SSH has a host key to reject (#5185); a remote desktop a server
    // certificate (#6590).
    "host-key-rejected": ["ssh", "rdp", "vnc", "unknown"],
    // Only an SSH host key is checked against known_hosts (#7818).
    "host-key-revoked": ["ssh", "unknown"],
    // A stopped container; Docker / Podman not running (#6588).
    "not-running": ["docker"],
    "runtime-unavailable": FAMILIES,
    // SSH key, algorithm, proxy and shell failures; family-neutral (#6589).
    "key-unusable": FAMILIES,
    // A missing key file (#7900); family-neutral.
    "key-missing": FAMILIES,
    "no-common-algorithm": FAMILIES,
    "proxy-failed": FAMILIES,
    "shell-refused": FAMILIES,
    // Remote-desktop TLS, helper and security-type failures (#6590).
    "tls-failed": FAMILIES,
    "helper-unavailable": FAMILIES,
    "security-unsupported": FAMILIES,
    // A container image the runtime could not get (#8754); family-neutral.
    "image-unavailable": FAMILIES,
    // A shell user the target does not have (#9507); family-neutral copy.
    "user-not-found": FAMILIES,
    other: [],
  };

  for (const [kind, withHint] of Object.entries(EXPECTED) as [
    ConnectionErrorKind,
    BackendFamily[],
  ][]) {
    for (const family of FAMILIES) {
      const expected = withHint.includes(family);
      it(`${kind} on ${family} ${expected ? "has" : "has no"} hint`, () => {
        const hint = connectionErrorHint(family, kind);
        if (expected) {
          expect(hint?.text).toBeTruthy();
        } else {
          expect(hint).toBeNull();
        }
      });
    }
  }

  it("gives the SSH agent-auth hint a title and the platform start command", () => {
    const hint = connectionErrorHint("ssh", "agent-auth", "linux");
    expect(hint?.title).toBe("SSH agent not ready");
    expect(hint?.command).toContain("ssh-agent");
    expect(connectionErrorHint("ssh", "agent-auth", "windows")?.command).toContain(
      "Start-Service ssh-agent"
    );
  });

  // #1831: only Linux has the dialout group.
  it("offers the dialout fix for a serial permission error only on Linux", () => {
    expect(connectionErrorHint("serial", "permission", "linux")?.command).toBe(
      "sudo usermod -aG dialout $USER"
    );
    for (const platform of ["windows", "macos"] as const) {
      const hint = connectionErrorHint("serial", "permission", platform);
      expect(hint?.command).toBeUndefined();
      expect(hint?.text).not.toMatch(/dialout/);
      // The heading names the permission problem (#8754): no panel title.
      expect(hint?.title).toBeUndefined();
    }
  });

  // #4368: the backend now reports a held COM port as "busy", so the Windows
  // permission hint must no longer guess that another program holds the port.
  it("gives a pure permission hint for a serial permission error on Windows", () => {
    const hint = connectionErrorHint("serial", "permission", "windows");
    expect(hint?.text).toContain("permission");
    expect(hint?.text).not.toMatch(/another application/i);
  });

  it("gives device guidance for serial not-found and busy", () => {
    expect(hintText("serial", "not-found")).toMatch(/device is plugged in/);
    expect(hintText("serial", "busy")).toBe(
      "Another program is using this port. Close it, then select “Retry”."
    );
  });

  it("gives container guidance for docker not-found (#3784)", () => {
    expect(hintText("docker", "not-found")).toContain("No container with this name exists");
    expect(hintText("docker", "not-found")).toContain("docker compose up");
    // "is running" is the stopped-container screen's fact (#6631).
    expect(hintText("docker", "not-found")).not.toContain("is running");
  });

  it("names the configured container in the docker not-found hint (#6631)", () => {
    expect(
      connectionErrorHint("docker", "not-found", "linux", { containerName: "missing-web" })?.text
    ).toBe(
      "No container named “missing-web” exists. Check the name, or start its Compose project (for example with docker compose up -d)."
    );
    // A blank name falls back to the unnamed copy.
    expect(
      connectionErrorHint("docker", "not-found", "linux", { containerName: "  " })?.text
    ).toMatch(/^No container with this name exists/);
  });
});

describe("network failure kinds (#5183)", () => {
  it("explain a refused, unreachable and unresolvable host in plain language", () => {
    expect(hintText("ssh", "refused")).toMatch(/nothing is accepting connections on this port/i);
    expect(hintText("ssh", "refused")).toMatch(/port number/i);
    expect(hintText("telnet", "unreachable")).toMatch(/network or VPN/i);
    expect(hintText("ssh", "dns")).toMatch(/host name could not be resolved/i);
  });

  it("never echo an OS error code", () => {
    for (const kind of ["refused", "unreachable", "dns"] as const) {
      expect(hintText("ssh", kind)).not.toMatch(/os error|errno|\d{2,}/i);
    }
  });

  it("name themselves in the failure heading; other kinds keep the generic one", () => {
    expect(connectionErrorHeading("refused")).toBe("Connection refused");
    expect(connectionErrorHeading("unreachable")).toBe("Host unreachable");
    expect(connectionErrorHeading("dns")).toBe("Host not found");
    expect(connectionErrorHeading("timeout")).toBeNull();
    expect(connectionErrorHeading("other")).toBeNull();
  });

  // #8465: a rejected sign-in names itself too; only SSH signs in with a key.
  it("head a rejected sign-in, naming a refused SSH key apart", () => {
    expect(connectionErrorHeading("auth", "ssh")).toBe("Sign-in rejected");
    expect(connectionErrorHeading("auth", "ssh", false, undefined, undefined, "password")).toBe(
      "Sign-in rejected"
    );
    expect(connectionErrorHeading("auth", "ssh", false, undefined, undefined, "key")).toBe(
      "Key not accepted"
    );
    for (const family of ["telnet", "ftp", "rdp", "vnc", "unknown"] as const) {
      expect(connectionErrorHeading("auth", family, false, undefined, undefined, "key")).toBe(
        "Sign-in rejected"
      );
    }
  });

  it("are the only network kinds", () => {
    expect(isNetworkErrorKind("refused")).toBe(true);
    expect(isNetworkErrorKind("unreachable")).toBe(true);
    expect(isNetworkErrorKind("dns")).toBe(true);
    expect(isNetworkErrorKind("timeout")).toBe(false);
    expect(isNetworkErrorKind("auth")).toBe(false);
  });

  // The wire shape the backend sends for a refused connect (the envelope of
  // `TerminalError::from_session_spawn` for a core `Refused`).
  it("classify the refused IPC envelope by its code", () => {
    const parsed = parseBackendError({
      code: "refused",
      message: "db.internal:2222: Connection refused (os error 61)",
      details: null,
    });
    expect(connectionErrorKindFromCode(parsed.code)).toBe("refused");
    expect(parsed.message).toBe("db.internal:2222: Connection refused (os error 61)");
    expect(parsed.message).not.toMatch(/failed:.*failed:/i);
  });
});

describe("host-key and certificate rejection in the editor (#10096)", () => {
  const editor = { retryLabel: "Test" };

  it("tells the editor to test again and fix the host or port there", () => {
    expect(connectionErrorHint("ssh", "host-key-rejected", "linux", editor)?.text).toBe(
      "Confirm the key's fingerprint with the server's administrator, then select “Test” to review it again. If the host or port is wrong, fix it here."
    );
  });

  it("words an RDP certificate the same way in the editor", () => {
    expect(connectionErrorHint("rdp", "host-key-rejected", "linux", editor)?.text).toBe(
      "Confirm the certificate's fingerprint with the server's administrator, then select “Test” to review it again. If the host or port is wrong, fix it here."
    );
  });

  it("keeps the connect overlay's wording without a retry label", () => {
    expect(connectionErrorHint("ssh", "host-key-rejected")?.text).toBe(
      "Review the key again once its fingerprint is confirmed with the server's administrator, or edit the connection if the host or port is wrong."
    );
    expect(connectionErrorHint("rdp", "host-key-rejected")?.text).toBe(
      "Review the certificate again once its fingerprint is confirmed with the server's administrator, or edit the connection if the host or port is wrong."
    );
  });
});

describe("revoked host key (#7818)", () => {
  it("maps host_key_revoked to its own kind, heading and hint", () => {
    expect(connectionErrorKindFromCode("host_key_revoked")).toBe("host-key-revoked");
    expect(connectionErrorHeading("host-key-revoked")).toBe(
      "This server's host key has been revoked"
    );
    const hint = connectionErrorHint("ssh", "host-key-revoked")?.text ?? "";
    expect(hint).toMatch(/known_hosts marks this key as revoked/);
    expect(hint).toMatch(/Ask the server's administrator/);
    expect(hint).not.toMatch(/review the key/i);
  });

  it("offers no Retry, keeps Edit connection and its raw text behind Details", () => {
    expect(isRetryableErrorKind("host-key-revoked")).toBe(false);
    expect(isEditableErrorKind("host-key-revoked")).toBe(true);
    expect(isSelfExplainingErrorKind("host-key-revoked")).toBe(false);
    const hint = connectionErrorHint("ssh", "host-key-revoked");
    expect(isHintLedErrorKind("host-key-revoked", hint)).toBe(true);
  });

  it("leaves a user's own rejection worded as before", () => {
    expect(connectionErrorKindFromCode("host_key_untrusted")).toBe("host-key-rejected");
    expect(connectionErrorHeading("host-key-rejected", "ssh")).toBe("You rejected the host key");
    expect(isRetryableErrorKind("host-key-rejected")).toBe(true);
  });
});

describe("rejected host key (#5185)", () => {
  it("maps host_key_untrusted to host-key-rejected with its own heading and hint", () => {
    expect(connectionErrorKindFromCode("host_key_untrusted")).toBe("host-key-rejected");
    expect(connectionErrorHeading("host-key-rejected")).toBe("You rejected the host key");
    expect(connectionErrorHint("ssh", "host-key-rejected")?.text).toMatch(/review the key again/i);
    expect(connectionErrorHint("ssh", "host-key-rejected")?.text).toMatch(/edit the connection/i);
    expect(isNetworkErrorKind("host-key-rejected")).toBe(false);
  });

  it("is the only self-explaining kind: its screen drops the raw error box (#5662)", () => {
    expect(isSelfExplainingErrorKind("host-key-rejected")).toBe(true);
    for (const kind of ["auth", "refused", "timeout", "other"] as const) {
      expect(isSelfExplainingErrorKind(kind)).toBe(false);
    }
  });
});

describe("Docker attach and runtime failures (#6588)", () => {
  it("maps not_running and runtime_unavailable to their kinds", () => {
    expect(connectionErrorKindFromCode("not_running")).toBe("not-running");
    expect(connectionErrorKindFromCode("runtime_unavailable")).toBe("runtime-unavailable");
  });

  it("names a stopped container in the heading and offers to start it", () => {
    expect(connectionErrorHeading("not-running")).toBe("Container not running");
    expect(hintText("docker", "not-running")).toMatch(/can start it/i);
  });

  it("says Docker is not running, in the heading and the hint", () => {
    expect(connectionErrorHeading("runtime-unavailable", "docker", false, "docker")).toBe(
      "Docker is not running"
    );
    expect(
      connectionErrorHint("docker", "runtime-unavailable", "linux", { containerRuntime: "docker" })
        ?.text
    ).toBe("termiHub can't reach Docker. Start Docker, then retry.");
  });

  it("lead with the hint and keep the raw text behind Details", () => {
    for (const kind of ["not-running", "runtime-unavailable"] as const) {
      expect(isHintLedErrorKind(kind, connectionErrorHint("docker", kind))).toBe(true);
      expect(isNetworkErrorKind(kind)).toBe(false);
    }
    // Without a hint the raw text is all there is, so it stays in view.
    expect(isHintLedErrorKind("not-running", null)).toBe(false);
    expect(isHintLedErrorKind("refused", null)).toBe(true);
  });

  // This used to pin `false` on purpose: a missing container kept the generic
  // "Connection failed" heading and led with the raw 404 text (#6588 changed
  // only its two siblings). #6631 gives it a heading and a hint that say the
  // same thing, so it now leads with the hint like the other Docker failures.
  it("lead a missing container or serial port with the hint (#6631)", () => {
    for (const family of ["docker", "serial"] as const) {
      expect(isHintLedErrorKind("not-found", connectionErrorHint(family, "not-found"))).toBe(true);
    }
    // Other backends have no curated hint, so the raw text stays in view.
    expect(isHintLedErrorKind("not-found", connectionErrorHint("ssh", "not-found"))).toBe(false);
  });

  it("name a missing container or serial port in the heading (#6631)", () => {
    expect(connectionErrorHeading("not-found", "docker")).toBe("Container not found");
    expect(connectionErrorHeading("not-found", "serial")).toBe("Serial port not found");
    for (const family of ["ssh", "telnet", "ftp", "unknown"] as const) {
      expect(connectionErrorHeading("not-found", family)).toBeNull();
    }
    expect(connectionErrorHeading("not-found")).toBeNull();
  });

  it("classify the Docker attach envelopes by their code", () => {
    const missing = parseBackendError({
      code: "not_found",
      message: "Container “web” was not found or is not accessible: No such container: web",
      details: null,
    });
    expect(connectionErrorKindFromCode(missing.code)).toBe("not-found");
    expect(connectionErrorHeading("not-found", "docker")).toBe("Container not found");
    expect(missing.message).not.toMatch(/Session not found|Failed to spawn/);
  });
});

describe("SSH key, algorithm, proxy and shell failures (#6589)", () => {
  const KINDS = [
    ["key_unusable", "key-unusable", "The SSH key file can't be read"],
    ["key_missing", "key-missing", "SSH key file not found"],
    [
      "no_common_algorithm",
      "no-common-algorithm",
      "termiHub and the server share no SSH algorithm",
    ],
    ["proxy_failed", "proxy-failed", "The proxy refused the connection"],
    ["shell_refused", "shell-refused", "Signed in, but the server did not start a shell"],
  ] as const;

  it("maps each code to its kind and heading, and leads with the hint", () => {
    for (const [code, kind, heading] of KINDS) {
      expect(connectionErrorKindFromCode(code)).toBe(kind);
      expect(connectionErrorHeading(kind)).toBe(heading);
      expect(isHintLedErrorKind(kind, connectionErrorHint("ssh", kind))).toBe(true);
      expect(isNetworkErrorKind(kind)).toBe(false);
    }
  });

  it("gives an unusable key the ssh-keygen re-encrypt command for its key", () => {
    const hint = connectionErrorHint("ssh", "key-unusable", "linux", {
      keyPath: "~/.ssh/id_work",
    });
    expect(hint?.text).toMatch(/key path/i);
    // The hint text names the file, not only Details (#7900).
    expect(hint?.text).toContain("~/.ssh/id_work");
    expect(hint?.command).toBe("ssh-keygen -p -f ~/.ssh/id_work");
  });

  it("gives a blank key path's unusable default keys no re-encrypt command (#7900)", () => {
    const hint = connectionErrorHint("ssh", "key-unusable");
    expect(hint?.text).toContain("~/.ssh/id_rsa, ~/.ssh/id_ecdsa, ~/.ssh/id_ed25519");
    expect(hint?.command).toBeUndefined();
  });

  it("names the missing key file and suggests no command (#7900)", () => {
    const hint = connectionErrorHint("ssh", "key-missing", "linux", {
      keyPath: " ~/.ssh/id_work ",
    });
    expect(hint?.text).toBe(
      "termiHub looked for ~/.ssh/id_work. Pick the key this server knows in the connection."
    );
    expect(hint?.command).toBeUndefined();
  });

  it("names the default keys tried for a blank key path (#7900)", () => {
    for (const keyPath of [undefined, "", "  "]) {
      const hint = connectionErrorHint("ssh", "key-missing", "linux", { keyPath });
      expect(hint?.text).toContain(
        "termiHub looked for ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519"
      );
      expect(hint?.command).toBeUndefined();
    }
  });

  it("quotes a key path a shell would split, keeping ~ expandable", () => {
    expect(sshKeyReencryptCommand("~/My Keys/id_rsa")).toBe('ssh-keygen -p -f ~/"My Keys/id_rsa"');
    expect(sshKeyReencryptCommand("/keys/a b")).toBe('ssh-keygen -p -f "/keys/a b"');
    expect(sshKeyReencryptCommand("C:\\Users\\me\\.ssh\\id")).toBe(
      "ssh-keygen -p -f C:\\Users\\me\\.ssh\\id"
    );
    expect(sshKeyReencryptCommand("  ")).toBe("ssh-keygen -p -f <key file>");
  });

  it("says an old or locked-down server is the likely cause", () => {
    expect(hintText("ssh", "no-common-algorithm")).toMatch(/too old or locked down/);
  });
});

describe("remote-desktop certificate, TLS, helper and security failures (#6590)", () => {
  it("names a rejected RDP certificate as a certificate, not a host key", () => {
    expect(connectionErrorKindFromCode("host_key_untrusted")).toBe("host-key-rejected");
    expect(connectionErrorHeading("host-key-rejected", "rdp")).toBe("You rejected the certificate");
    expect(connectionErrorHeading("host-key-rejected", "ssh")).toBe("You rejected the host key");
    expect(hintText("rdp", "host-key-rejected")).toMatch(/Review the certificate again/);
    expect(hintText("rdp", "host-key-rejected")).not.toMatch(/host key/);
    expect(isSelfExplainingErrorKind("host-key-rejected")).toBe(true);
  });

  const KINDS = [
    ["tls_failed", "tls-failed", "The secure connection could not be set up"],
    ["helper_unavailable", "helper-unavailable", "termiHub's RDP component is missing or damaged"],
    ["security_unsupported", "security-unsupported", "The server's security type isn't supported"],
  ] as const;

  it("maps each code to its kind and heading, and leads with the hint", () => {
    for (const [code, kind, heading] of KINDS) {
      expect(connectionErrorKindFromCode(code)).toBe(kind);
      expect(connectionErrorHeading(kind, "rdp")).toBe(heading);
      expect(isHintLedErrorKind(kind, connectionErrorHint("vnc", kind))).toBe(true);
      expect(isNetworkErrorKind(kind)).toBe(false);
    }
  });

  it("points a VNC TLS failure at the connection's TLS settings", () => {
    expect(hintText("vnc", "tls-failed")).toMatch(/CA bundle/);
    expect(hintText("rdp", "tls-failed")).toMatch(/security setting/);
    expect(editFieldsForFailure("tls-failed", "vnc")).toEqual(["tlsCaPath", "tlsVerify"]);
    expect(editFieldsForFailure("tls-failed", "rdp")).toEqual(["securityMode"]);
  });

  it("tells the user to reinstall for a missing helper, never to build it", () => {
    const text = hintText("rdp", "helper-unavailable");
    expect(text).toMatch(/Reinstall termiHub/);
    expect(text).not.toMatch(/build-rdp-sidecar|TERMIHUB_RDP_HELPER/);
    expect(isRetryableErrorKind("helper-unavailable")).toBe(false);
    expect(isEditableErrorKind("helper-unavailable")).toBe(false);
    expect(isRetryableErrorKind("tls-failed")).toBe(true);
  });

  it("names the VNC security types to enable on the server", () => {
    expect(hintText("vnc", "security-unsupported")).toMatch(/VNC password authentication/);
    expect(hintText("rdp", "security-unsupported")).not.toMatch(/VNC/);
  });

  // A refused RDP security negotiation says what to set instead, by the
  // Security setting the server refused (#7108).
  it.each([
    ["nla", /doesn't accept Network Level Authentication.*Set Security to Auto or TLS/],
    ["tls", /requires Network Level Authentication.*Set Security to Auto or NLA/],
    ["auto", /accepts neither TLS nor NLA.*allow TLS or NLA/],
    [undefined, /accepts neither TLS nor NLA/],
  ])("points a refused RDP negotiation under %s at the Security setting", (mode, hint) => {
    const text = connectionErrorHint("rdp", "security-unsupported", "linux", {
      securityMode: mode,
    })?.text;
    expect(text).toMatch(hint);
    expect(text).not.toMatch(/VNC/);
  });

  it("opens the RDP Security setting for a refused negotiation", () => {
    expect(editFieldsForFailure("security-unsupported", "rdp")).toEqual(["securityMode"]);
    expect(editFieldsForFailure("security-unsupported", "vnc")).toEqual(["host"]);
    expect(isEditableErrorKind("security-unsupported")).toBe(true);
  });
});

describe("editFieldsForFailure (#6589)", () => {
  it("points each SSH kind at the field that fixes it", () => {
    expect(editFieldsForFailure("key-unusable", "ssh")[0]).toBe("keyPath");
    expect(editFieldsForFailure("key-missing", "ssh")[0]).toBe("keyPath");
    expect(editFieldsForFailure("proxy-failed", "ssh")[0]).toBe("proxyHost");
    expect(editFieldsForFailure("auth", "ssh")[0]).toBe("username");
    expect(editFieldsForFailure("refused", "ssh")).toEqual(["port"]);
    expect(editFieldsForFailure("dns", "ssh")).toEqual(["host"]);
    expect(editFieldsForFailure("shell-refused", "ssh")).toEqual(["host"]);
  });

  it("uses the SSH tunnel's key on a remote desktop", () => {
    expect(editFieldsForFailure("key-unusable", "rdp")[0]).toBe("sshKeyPath");
    expect(editFieldsForFailure("key-missing", "vnc")[0]).toBe("sshKeyPath");
    expect(editFieldsForFailure("proxy-failed", "vnc")).toContain("sshProxyHost");
  });

  it("points a serial device failure at the port field", () => {
    for (const kind of ["not-found", "permission", "busy", "timeout"] as const) {
      expect(editFieldsForFailure(kind, "serial")).toEqual(["port"]);
    }
  });

  it("points a Docker attach failure at the container, then its other targets", () => {
    for (const kind of ["not-found", "not-running"] as const) {
      expect(editFieldsForFailure(kind, "docker")).toEqual([
        "existingContainer",
        "composeService",
        "image",
      ]);
    }
    expect(editFieldsForFailure("runtime-unavailable", "docker")).toEqual(["runtime"]);
  });

  it("asks for the user name on a rejected sign-in, for every type", () => {
    for (const family of ["ssh", "telnet", "rdp", "vnc", "ftp"] as const) {
      expect(editFieldsForFailure("auth", family)[0]).toBe("username");
      expect(editFieldsForFailure("auth", family, { username: "alice" })[0]).toBe("username");
    }
  });

  // #10256: a VNC server usually signs in with a password only, so a rejected
  // sign-in on a connection with no user name points at Password.
  it("points a rejected sign-in at Password when no user name is set", () => {
    for (const family of ["ssh", "telnet", "rdp", "vnc", "ftp"] as const) {
      for (const username of [undefined, null, "", "  "]) {
        expect(editFieldsForFailure("auth", family, { host: "h", username })).toEqual([
          "password",
          "username",
          "sshUsername",
        ]);
      }
    }
  });
});

describe("local shell start failures (#6749)", () => {
  it("heads a local start failure with shell wording, not 'Connection'", () => {
    for (const kind of ["not-found", "permission", "other"] as const) {
      expect(connectionErrorHeading(kind, "local")).toBe("Couldn't start the shell");
    }
    // A timeout keeps its own heading; other families are unchanged.
    expect(connectionErrorHeading("timeout", "local")).toBeNull();
    expect(connectionErrorHeading("other", "ssh")).toBeNull();
    expect(connectionErrorHeading("permission", "ssh")).toBeNull();
  });

  it("points a saved connection's missing shell at its Shell setting", () => {
    expect(
      connectionErrorHint("local", "not-found", "linux", {
        shellProgram: "/opt/foo",
        savedConnection: true,
      })?.text
    ).toBe("termiHub could not find /opt/foo. Check the Shell setting of this connection.");
  });

  it("points a default-shell failure at Settings", () => {
    for (const savedConnection of [true, false]) {
      expect(connectionErrorHint("local", "not-found", "macos", { savedConnection })?.text).toBe(
        "termiHub could not find the default shell. Check the default shell in Settings ▸ General."
      );
    }
  });

  it("asks an unsaved terminal to check the path of its named shell", () => {
    expect(connectionErrorHint("local", "not-found", "linux", { shellProgram: "fish" })?.text).toBe(
      "termiHub could not find fish. Check the path, or choose another shell."
    );
  });

  it("says a non-executable shell can't be run", () => {
    expect(
      connectionErrorHint("local", "permission", "linux", {
        shellProgram: "/opt/mysh",
        savedConnection: true,
      })?.text
    ).toBe(
      "termiHub can't run /opt/mysh: it is not an executable program. Check the Shell setting of this connection."
    );
  });

  it("leads with the hint and keeps the raw spawn text behind Details", () => {
    const hint = connectionErrorHint("local", "not-found");
    expect(isHintLedErrorKind("not-found", hint)).toBe(true);
  });

  it("opens the editor on the custom shell path, then the shell picker", () => {
    for (const kind of ["not-found", "permission", "other"] as const) {
      expect(editFieldsForFailure(kind, "local")).toEqual(["customShellPath", "shell"]);
    }
  });

  it("classifies the backend's typed codes, not the message", () => {
    expect(
      connectionErrorKindFromCode(parseBackendError({ code: "not_found", message: "x" }).code)
    ).toBe("not-found");
  });
});

describe("shell start wording for WSL and Docker exec (#6757)", () => {
  it("says which sessions start a shell", () => {
    expect(startsAShell("local")).toBe(true);
    expect(startsAShell("wsl")).toBe(true);
    expect(startsAShell("docker", true)).toBe(true);
    expect(startsAShell("docker")).toBe(false);
    expect(startsAShell("ssh")).toBe(false);
  });

  it("heads their start failures with shell wording", () => {
    for (const kind of ["permission", "other"] as const) {
      expect(connectionErrorHeading(kind, "unknown", startsAShell("wsl"))).toBe(
        "Couldn't start the shell"
      );
      expect(connectionErrorHeading(kind, "docker", startsAShell("docker", true))).toBe(
        "Couldn't start the shell"
      );
    }
    expect(connectionErrorHeading("not-found", "unknown", startsAShell("wsl"))).toBe(
      "Couldn't start the shell"
    );
  });

  it("keeps a missing container, a timeout and a new container's failure as they were", () => {
    expect(connectionErrorHeading("not-found", "docker", true)).toBe(
      connectionErrorHeading("not-found", "docker")
    );
    expect(connectionErrorHeading("timeout", "unknown", true)).toBeNull();
    expect(connectionErrorHeading("other", "docker", startsAShell("docker"))).toBeNull();
  });
});

describe("missing WSL distribution (#6991)", () => {
  it("names itself in the heading, not as a shell that could not start", () => {
    expect(connectionErrorHeading("not-found", "wsl", startsAShell("wsl"))).toBe(
      "WSL distribution not found"
    );
    // Other WSL start failures keep the shell wording (#6757).
    expect(connectionErrorHeading("permission", "wsl", startsAShell("wsl"))).toBe(
      "Couldn't start the shell"
    );
  });

  it("names the distribution and the command that installs it", () => {
    const hint = connectionErrorHint("wsl", "not-found", "windows", {
      distribution: "Ubuntu-22.04",
    });
    expect(hint?.text).toContain("“Ubuntu-22.04” is not installed");
    expect(hint?.text).toContain("Distribution setting");
    expect(hint?.command).toBe("wsl --install -d Ubuntu-22.04");
    expect(connectionErrorHint("wsl", "not-found")?.text).toContain(
      "This WSL distribution is not installed"
    );
  });

  it("leads with the hint and keeps the raw text behind Details", () => {
    const hint = connectionErrorHint("wsl", "not-found");
    expect(isHintLedErrorKind("not-found", hint)).toBe(true);
  });

  it("Edit connection focuses the Distribution field", () => {
    expect(editFieldsForFailure("not-found", "wsl")).toEqual(["distribution"]);
  });

  it("a WSL timeout gets its own guidance, never the local shell's (#8754)", () => {
    expect(hintText("wsl", "timeout")).not.toBe(hintText("local", "timeout"));
    expect(hintText("wsl", "timeout")).not.toMatch(/shell/);
  });
});

describe("shellFixInSettings (#6757)", () => {
  it("is the default shell, or an unsaved terminal's shell", () => {
    expect(shellFixInSettings("local", "not-found")).toBe(true);
    expect(shellFixInSettings("local", "permission", { savedConnection: true })).toBe(true);
    expect(shellFixInSettings("local", "not-found", { shellProgram: "fish" })).toBe(true);
  });

  it("is not a saved connection's own shell, another kind or another family", () => {
    expect(
      shellFixInSettings("local", "not-found", { shellProgram: "/opt/x", savedConnection: true })
    ).toBe(false);
    expect(shellFixInSettings("local", "other")).toBe(false);
    expect(shellFixInSettings("serial", "not-found")).toBe(false);
  });
});

describe("Docker recovery copy names the runtime and the container (#6993)", () => {
  const hint = (platform: "linux" | "macos" | "windows", containerRuntime?: string) =>
    connectionErrorHint("docker", "runtime-unavailable", platform, { containerRuntime });

  it("reads a connection's runtime setting, detecting for anything else", () => {
    expect(containerRuntimeChoice("docker")).toBe("docker");
    expect(containerRuntimeChoice("podman")).toBe("podman");
    expect(containerRuntimeChoice("auto")).toBe("auto");
    expect(containerRuntimeChoice(undefined)).toBe("auto");
    expect(containerRuntimeChoice("nerdctl")).toBe("auto");
  });

  it("heads an unreachable runtime with the runtime the connection uses", () => {
    expect(runtimeUnavailableHeading("docker")).toBe("Docker is not running");
    expect(runtimeUnavailableHeading("podman")).toBe("Podman is not running");
    expect(runtimeUnavailableHeading(undefined)).toBe("Docker or Podman is not running");
    expect(connectionErrorHeading("runtime-unavailable", "docker", false, "podman")).toBe(
      "Podman is not running"
    );
    // Only a Docker connection names a runtime.
    expect(connectionErrorHeading("runtime-unavailable", "ssh", false, "podman")).toBe(
      "Docker is not running"
    );
  });

  it("gives Podman's machine start command on macOS and Windows only", () => {
    for (const platform of ["macos", "windows"] as const) {
      expect(hint(platform, "podman")?.command).toBe(PODMAN_MACHINE_START_COMMAND);
      expect(hint(platform, "auto")?.command).toBe(PODMAN_MACHINE_START_COMMAND);
      expect(hint(platform, "docker")?.command).toBeUndefined();
    }
    expect(hint("linux", "podman")).toEqual({
      text: "termiHub can't reach Podman. Start Podman, then retry.",
    });
    expect(hint("linux", "auto")?.command).toBeUndefined();
    expect(hint("linux", "auto")?.text).toMatch(/neither Docker nor Podman/);
  });

  it("names the stopped container in its hint", () => {
    expect(
      connectionErrorHint("docker", "not-running", "linux", { containerName: " web " })?.text
    ).toBe("The container web exists but is stopped. termiHub can start it and connect.");
    expect(connectionErrorHint("ssh", "not-running")).toBeNull();
  });

  it("heads and hints a stopped Compose service as a service (#9503)", () => {
    expect(
      connectionErrorHint("docker", "not-running", "linux", { composeService: "shop/web" })?.text
    ).toBe(
      "The Compose service shop/web exists but is stopped. termiHub can start it and connect."
    );
    expect(
      connectionErrorHeading(
        "not-running",
        "docker",
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        "shop/web"
      )
    ).toBe("Compose service not running");
  });
});

describe("busy serial port (#7109)", () => {
  it("heads a busy serial port with its name", () => {
    expect(connectionErrorHeading("busy", "serial", false, undefined, "/dev/ttyUSB0")).toBe(
      "/dev/ttyUSB0 is in use"
    );
  });

  it("falls back to a generic busy heading without a port", () => {
    expect(connectionErrorHeading("busy", "serial")).toBe("Serial port in use");
    expect(connectionErrorHeading("busy", "serial", false, undefined, "  ")).toBe(
      "Serial port in use"
    );
  });

  it("keeps the generic heading for a busy failure on another backend", () => {
    expect(connectionErrorHeading("busy", "ssh")).toBeNull();
  });

  it("names the tab that already has the port open", () => {
    const copy = serialPortInTabCopy("Bench console");
    expect(copy.heading).toBe("Port already open in “Bench console”");
    expect(copy.hint.text).toMatch(/Switch to that tab/);
  });
});

describe("failure copy for serial permission, image pull and timeouts (#8754)", () => {
  it("heads a serial permission error with the port it could not open", () => {
    expect(connectionErrorHeading("permission", "serial", false, undefined, "/dev/ttyUSB0")).toBe(
      "No permission to open /dev/ttyUSB0"
    );
    expect(connectionErrorHeading("permission", "serial")).toBe(
      "No permission to open the serial port"
    );
  });

  it("leads a serial permission error with its hint, but not a local shell's", () => {
    for (const platform of ["linux", "macos", "windows"] as const) {
      const hint = connectionErrorHint("serial", "permission", platform);
      expect(isHintLedErrorKind("permission", hint, "serial")).toBe(true);
    }
    const local = connectionErrorHint("local", "permission");
    expect(isHintLedErrorKind("permission", local, "local")).toBe(false);
    expect(isHintLedErrorKind("permission", null, "serial")).toBe(false);
  });

  it("never blames another application for a serial permission error on macOS", () => {
    expect(connectionErrorHint("serial", "permission", "macos")?.text).not.toMatch(
      /another application/i
    );
    expect(connectionErrorHint("serial", "permission", "macos")?.text).toMatch(/permission/);
  });

  it("maps image_unavailable to its kind, names the image and leads with the hint", () => {
    expect(connectionErrorKindFromCode("image_unavailable")).toBe("image-unavailable");
    expect(
      connectionErrorHeading(
        "image-unavailable",
        "docker",
        false,
        "docker",
        undefined,
        undefined,
        "ubuntuu:22.04"
      )
    ).toBe("Couldn't get image “ubuntuu:22.04”");
    expect(connectionErrorHeading("image-unavailable", "docker")).toBe("Couldn't get the image");
    const hint = connectionErrorHint("docker", "image-unavailable");
    expect(isHintLedErrorKind("image-unavailable", hint, "docker")).toBe(true);
    expect(isRetryableErrorKind("image-unavailable")).toBe(true);
    expect(isEditableErrorKind("image-unavailable")).toBe(true);
  });

  it("tells the user to check the image and sign in with the connection's runtime", () => {
    const text = (runtime: string) =>
      connectionErrorHint("docker", "image-unavailable", "linux", { containerRuntime: runtime })
        ?.text;
    expect(text("docker")).toBe(
      "Check the image name and tag. For a private registry, sign in first with docker login, then select “Retry”."
    );
    expect(text("podman")).toMatch(/podman login/);
    expect(text("podman")).not.toMatch(/docker/);
    expect(text("auto")).toMatch(/docker login or podman login/);
  });

  it("Edit connection opens a failed image pull on the Image field", () => {
    expect(editFieldsForFailure("image-unavailable", "docker")).toEqual(["image"]);
  });

  it("gives a WSL timeout its own hint with the command that starts the distribution", () => {
    const hint = connectionErrorHint("wsl", "timeout", "windows", { distribution: "Ubuntu" });
    expect(hint?.text).toMatch(/did not start in time/);
    expect(hint?.text).toMatch(/first start can take a minute/);
    expect(hint?.command).toBe("wsl -d Ubuntu");
    expect(connectionErrorHint("wsl", "timeout")?.command).toBe("wsl");
  });

  it("names the container runtime in a Docker timeout hint", () => {
    const text = (runtime?: string) =>
      connectionErrorHint("docker", "timeout", "linux", { containerRuntime: runtime })?.text;
    expect(text("docker")).toMatch(/Check that Docker is running/);
    expect(text("podman")).toMatch(/Check that Podman is running/);
    expect(text("podman")).not.toMatch(/Docker/);
    expect(text("auto")).toMatch(/Docker or Podman is running/);
    expect(text(undefined)).toMatch(/Docker or Podman is running/);
  });
});

// #8841, #8842: an SSH auth failure's cause refines the `auth` kind.
describe("connectionErrorHints — SSH sign-in failure causes", () => {
  it("refines auth by the cause, and leaves a refused key as auth", () => {
    expect(
      connectionErrorKindFromCode("auth_failed", {
        reason: "passphraseWrong",
        acceptedMethods: [],
      })
    ).toBe("auth-passphrase");
    expect(
      connectionErrorKindFromCode("auth_failed", {
        reason: "methodNotOffered",
        acceptedMethods: ["publickey"],
      })
    ).toBe("auth-method");
    expect(
      connectionErrorKindFromCode("auth_failed", {
        reason: "keyRefused",
        acceptedMethods: ["publickey"],
      })
    ).toBe("auth");
    expect(connectionErrorKindFromCode("auth_failed")).toBe("auth");
  });

  it("lets a new secret fix only a rejected secret, never an unoffered method", () => {
    expect(isSecretRejectionKind("auth")).toBe(true);
    expect(isSecretRejectionKind("auth-passphrase")).toBe(true);
    expect(isSecretRejectionKind("auth-method")).toBe(false);
  });

  it("heads an unoffered method after the connection's method", () => {
    const heading = (method: string) =>
      connectionErrorHeading("auth-method", "ssh", false, undefined, undefined, method);
    expect(heading("password")).toBe("This server doesn't accept password sign-in");
    expect(heading("key")).toBe("This server doesn't accept key sign-in");
    expect(heading("agent")).toBe("This server doesn't accept key sign-in");
    expect(connectionErrorHeading("auth-passphrase", "ssh")).toBe("Wrong passphrase");
  });

  it("names the accepted methods in plain words", () => {
    expect(authMethodNames(["publickey", "password", "keyboard-interactive"])).toBe(
      "public key, password, keyboard-interactive / one-time code"
    );
    expect(authMethodNames(["future-method"])).toBe("future-method");
    expect(
      connectionErrorHint("ssh", "auth-method", "linux", { acceptedAuthMethods: ["publickey"] })
        ?.text
    ).toBe("It accepts: public key. Change how the connection signs in.");
    expect(connectionErrorHint("ssh", "auth-method")?.text).toContain("administrator");
  });

  it("names the key a passphrase did not unlock, never the server", () => {
    const hint = connectionErrorHint("ssh", "auth-passphrase", "linux", {
      keyPath: "~/.ssh/id_ed25519",
    });
    expect(hint?.text).toBe(
      "The passphrase doesn't unlock the key id_ed25519. Enter the key's passphrase again."
    );
    expect(hint?.text).not.toContain("authorized_keys");
  });

  it("opens the editor at the auth method for an unoffered method", () => {
    expect(editFieldsForFailure("auth-method", "ssh")[0]).toBe("authMethod");
    expect(isHintLedErrorKind("auth-method", { text: "x" })).toBe(true);
  });
});

describe("a shell user the target does not have (#9507)", () => {
  it("maps user_not_found and heads it as a shell that could not start", () => {
    expect(connectionErrorKindFromCode("user_not_found")).toBe("user-not-found");
    expect(connectionErrorHeading("user-not-found", "wsl", startsAShell("wsl"))).toBe(
      "Couldn't start the shell"
    );
    expect(connectionErrorHeading("user-not-found", "docker", startsAShell("docker", true))).toBe(
      "Couldn't start the shell"
    );
  });

  it("names the user and the distribution or container, and leads with it", () => {
    const wsl = connectionErrorHint("wsl", "user-not-found", "windows", {
      shellUser: "bob",
      distribution: "Ubuntu",
    });
    expect(wsl?.text).toBe(
      "“Ubuntu” has no user “bob”. Fix the connection's User setting, or leave it blank for the distribution's default user."
    );
    const docker = connectionErrorHint("docker", "user-not-found", "linux", { shellUser: "node" });
    expect(docker?.text).toBe(
      "The container has no user “node”. Fix the connection's User setting, or leave it blank for the image's default user."
    );
    expect(connectionErrorHint("wsl", "user-not-found")?.text).toMatch(/User setting/);
    expect(isHintLedErrorKind("user-not-found", docker, "docker")).toBe(true);
  });

  it("opens the editor at the User setting", () => {
    expect(editFieldsForFailure("user-not-found", "wsl")).toEqual(["user"]);
    expect(editFieldsForFailure("user-not-found", "docker")).toEqual(["user"]);
  });
});

describe("a hint names the retry button of the surface it is shown on (#9890)", () => {
  const retryHints = (context: { retryLabel?: string } = {}) => [
    connectionErrorHint("serial", "busy", "linux", context)?.text,
    connectionErrorHint("serial", "permission", "macos", context)?.text,
    connectionErrorHint("docker", "image-unavailable", "linux", context)?.text,
    connectionErrorHint("wsl", "timeout", "windows", context)?.text,
    serialPortInTabCopy("Bench console", context.retryLabel).hint.text,
  ];

  it("names Retry on the connect screen", () => {
    for (const text of retryHints()) {
      expect(text).toContain("“Retry”");
      expect(text).not.toContain("{action}");
    }
  });

  it("names the surface's own button when it passes one", () => {
    for (const text of retryHints({ retryLabel: "Test" })) {
      expect(text).toContain("“Test”");
      expect(text).not.toContain("Retry");
    }
  });
});
