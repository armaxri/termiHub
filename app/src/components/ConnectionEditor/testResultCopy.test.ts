import { describe, it, expect } from "vitest";
import {
  SIGN_IN_UNCHECKED_SUFFIX,
  agentTestReachedText,
  classifyTestFailure,
  schemaFieldLabel,
  testReachedText,
  testVerified,
} from "./testResultCopy";
import type { SettingsSchema } from "@/types/schema";
import { connectionErrorHeading } from "@/utils/connectionErrorHints";

describe("testReachedText (#6645)", () => {
  it("says an SSH test signed in, as whom and on which host (#8889)", () => {
    expect(
      testReachedText("ssh", { host: "build.example.com", port: 22, username: "ops" }, "Build")
    ).toBe("Signed in as ops on build.example.com:22");
  });

  it("leaves out the parts the form does not set", () => {
    expect(testReachedText("telnet", { host: "switch-1" }, "")).toBe("Reached switch-1");
    expect(testReachedText("vnc", { host: "kiosk", port: "5901" }, "")).toBe(
      "Signed in to kiosk:5901"
    );
  });

  it("names a serial port, a container and a shell", () => {
    expect(testReachedText("serial", { port: "/dev/ttyUSB0" }, "Board")).toBe(
      "Opened /dev/ttyUSB0"
    );
    expect(testReachedText("docker", { existingContainer: "web-1", image: "x" }, "")).toBe(
      "Found container web-1"
    );
    expect(testReachedText("docker", { composeService: "shop/web" }, "")).toBe(
      "Found service shop/web"
    );
    expect(testReachedText("docker", { image: "ubuntu:24.04" }, "")).toBe("Started ubuntu:24.04");
    expect(testReachedText("local", { shell: "zsh" }, "Mine")).toBe("Started zsh");
    expect(testReachedText("local", {}, "Mine")).toBe("Started the default shell");
  });

  it("falls back to the name, then to 'the target'", () => {
    expect(testReachedText("ssh", { host: "  " }, "Lab")).toBe("Reached Lab");
    expect(testReachedText("plugin-x", {}, "")).toBe("Reached the target");
  });
});

describe("the success line claims exactly what the Test verified (#9104)", () => {
  it("says an RDP or VNC test signed in, as whom, like SSH", () => {
    expect(
      testReachedText(
        "rdp",
        { host: "build-win.example.com", port: 3389, username: "builder", domain: "CORP" },
        "Build",
        undefined,
        { security: "credSsp" }
      )
    ).toBe("Signed in as builder on build-win.example.com:3389");
    expect(testReachedText("vnc", { host: "lab-screen", port: 5900, username: "viewer" }, "")).toBe(
      "Signed in as viewer on lab-screen:5900"
    );
    expect(testVerified("rdp", { securityMode: "nla" })).toBe("signed-in");
    expect(testVerified("vnc", {})).toBe("signed-in");
  });

  it("does not claim a telnet auto-login the Test never tried", () => {
    const settings = {
      host: "console.lab.example",
      port: 23,
      authMethod: "password",
      username: "admin",
    };
    expect(testVerified("telnet", settings)).toBe("sign-in-unchecked");
    const line = testReachedText("telnet", settings, "Console");
    expect(line).toBe("Reached console.lab.example:23 · sign-in not checked");
    expect(line).not.toContain("admin");
    expect(line).not.toMatch(/Signed in/);
  });

  it("a telnet connection without auto-login only says it reached the host", () => {
    expect(testVerified("telnet", { authMethod: "none" })).toBe("reached");
    expect(testReachedText("telnet", { host: "switch-1", port: 23, authMethod: "none" }, "")).toBe(
      "Reached switch-1:23"
    );
  });

  it("an RDP test in TLS mode, without CredSSP, does not claim a sign-in", () => {
    const settings = { host: "win", port: 3389, username: "builder", securityMode: "tls" };
    expect(testVerified("rdp", settings)).toBe("sign-in-unchecked");
    expect(testReachedText("rdp", settings, "")).toBe(
      `Reached win:3389${SIGN_IN_UNCHECKED_SUFFIX}`
    );
  });

  it("an RDP test in Auto mode whose server negotiated TLS does not claim a sign-in (#9119)", () => {
    const settings = { host: "win", port: 3389, username: "builder", securityMode: "auto" };
    const tls = { security: "tls" } as const;
    expect(testVerified("rdp", settings, tls)).toBe("sign-in-unchecked");
    const line = testReachedText("rdp", settings, "", undefined, tls);
    expect(line).toBe(`Reached win:3389${SIGN_IN_UNCHECKED_SUFFIX}`);
    expect(line).not.toContain("builder");
  });

  it("an RDP test in Auto mode whose server negotiated CredSSP says it signed in (#9119)", () => {
    const settings = { host: "win", port: 3389, username: "builder", securityMode: "auto" };
    const credSsp = { security: "credSsp" } as const;
    expect(testVerified("rdp", settings, credSsp)).toBe("signed-in");
    expect(testReachedText("rdp", settings, "", undefined, credSsp)).toBe(
      "Signed in as builder on win:3389"
    );
  });

  it("an RDP test in Auto mode without a negotiated security does not claim a sign-in", () => {
    expect(testVerified("rdp", { securityMode: "auto" })).toBe("sign-in-unchecked");
    expect(testVerified("rdp", {}, { security: null })).toBe("sign-in-unchecked");
  });

  it("the explicit RDP modes keep their verdict (#9119)", () => {
    expect(testVerified("rdp", { securityMode: "nla" })).toBe("signed-in");
    expect(testVerified("rdp", { securityMode: "nla" }, { security: "credSsp" })).toBe("signed-in");
    expect(testVerified("rdp", { securityMode: "tls" })).toBe("sign-in-unchecked");
    expect(testVerified("rdp", { securityMode: "tls" }, { security: "tls" })).toBe(
      "sign-in-unchecked"
    );
  });

  it("a type without a sign-in says it reached the target", () => {
    expect(testVerified("ftp", { host: "ftp.example.com" })).toBe("reached");
    expect(testReachedText("ftp", { host: "ftp.example.com", port: 21 }, "")).toBe(
      "Reached ftp.example.com:21"
    );
  });
});

describe("classifyTestFailure (#6645)", () => {
  it("uses the shared heading and hint for a network failure, raw text for Details", () => {
    const failure = classifyTestFailure(
      { code: "dns", message: "failed to lookup address information" },
      "ssh"
    );
    expect(failure.heading).toBe("Host not found");
    expect(failure.hint).not.toBeNull();
    expect(failure.raw).toBe("failed to lookup address information");
    expect(failure.fields).toEqual(["host"]);
  });

  it("points a refused connection at the port", () => {
    const failure = classifyTestFailure({ code: "refused", message: "refused" }, "ssh");
    expect(failure.heading).toBe("Connection refused");
    expect(failure.fields).toEqual(["port"]);
  });

  it("points a rejected sign-in at the user name", () => {
    const failure = classifyTestFailure({ code: "auth_failed", message: "denied" }, "ssh", {
      username: "ops",
    });
    expect(failure.heading).toBe("Sign-in rejected");
    expect(failure.fields[0]).toBe("username");
  });

  // #10256: most VNC servers sign in with a password only.
  it("points a rejected sign-in with no user name at the password", () => {
    const rejected = { code: "auth_failed", message: "denied" };
    expect(classifyTestFailure(rejected, "vnc", { host: "screen" }).fields[0]).toBe("password");
    expect(
      classifyTestFailure(rejected, "vnc", { host: "screen", username: "ada" }).fields[0]
    ).toBe("username");
  });

  it("names the key path in an unusable-key fix command", () => {
    const failure = classifyTestFailure({ code: "key_unusable", message: "bad cipher" }, "ssh", {
      keyPath: "~/.ssh/id_ed25519",
    });
    expect(failure.command).toBe("ssh-keygen -p -f ~/.ssh/id_ed25519");
    expect(failure.fields[0]).toBe("keyPath");
  });

  // #7900: Test and connect agree on a missing key file.
  it("names a missing key file and suggests no ssh-keygen command", () => {
    const failure = classifyTestFailure(
      { code: "key_missing", message: "SSH key file not found: ~/.ssh/id_work" },
      "ssh",
      { keyPath: "~/.ssh/id_work" }
    );
    expect(failure.heading).toBe("SSH key file not found");
    expect(failure.hint).toBe(
      "termiHub looked for ~/.ssh/id_work. Pick the key this server knows in the connection."
    );
    expect(failure.command).toBeNull();
    expect(failure.raw).toBe("SSH key file not found: ~/.ssh/id_work");
    expect(failure.fields[0]).toBe("keyPath");
  });

  it("names the default keys a blank key path tried when none exists", () => {
    const failure = classifyTestFailure(
      { code: "key_missing", message: "No SSH key found" },
      "ssh",
      {
        keyPath: "",
      }
    );
    expect(failure.hint).toContain("~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519");
    expect(failure.command).toBeNull();
  });

  it("points a refused RDP security negotiation at the Security setting (#7108)", () => {
    const failure = classifyTestFailure(
      { code: "security_unsupported", message: "negotiation failure" },
      "rdp",
      { securityMode: "nla" }
    );
    expect(failure.heading).toBe("The server's security type isn't supported");
    expect(failure.hint).toMatch(/Set Security to Auto or TLS/);
    expect(failure.fields).toEqual(["securityMode"]);
  });

  it("says Timed out for a timeout", () => {
    expect(classifyTestFailure({ code: "timeout", message: "t" }, "ssh").heading).toBe("Timed out");
  });

  it("keeps an unclassified failure generic, with no field to point at", () => {
    const failure = classifyTestFailure(new Error("boom"), "ssh");
    expect(failure.heading).toBe("Connection failed");
    expect(failure.raw).toBe("boom");
    expect(failure.fields).toEqual([]);
  });

  it("does not send a mistyped one-time code to a field", () => {
    const failure = classifyTestFailure(
      { code: "second_factor_failed", message: "bad code" },
      "ssh"
    );
    expect(failure.heading).toBe("Verification failed");
    expect(failure.fields).toEqual([]);
  });
});

describe("a Test failure is headed like the connect overlay (#9118)", () => {
  it("names a busy serial port", () => {
    const failure = classifyTestFailure(
      { code: "busy", message: "Device or resource busy" },
      "serial",
      {
        port: "/dev/ttyUSB1",
      }
    );
    expect(failure.heading).toBe(
      connectionErrorHeading("busy", "serial", false, undefined, "/dev/ttyUSB1")
    );
    expect(failure.heading).toBe("/dev/ttyUSB1 is in use");
  });

  it("names a serial port the OS will not open", () => {
    const failure = classifyTestFailure(
      { code: "permission_denied", message: "Permission denied" },
      "serial",
      { port: "/dev/ttyS-denied" }
    );
    expect(failure.heading).toBe("No permission to open /dev/ttyS-denied");
  });

  it("says a missing serial port is not found", () => {
    const failure = classifyTestFailure({ code: "not_found", message: "No such file" }, "serial", {
      port: "/dev/ttyUSB9",
    });
    expect(failure.heading).toBe("Serial port not found");
  });

  it("falls back to the unnamed serial heading without a port", () => {
    const failure = classifyTestFailure({ code: "busy", message: "busy" }, "serial", { port: " " });
    expect(failure.heading).toBe("Serial port in use");
  });

  it("leaves the other kinds' headings as they were", () => {
    const serial = { port: "/dev/ttyUSB1" };
    expect(classifyTestFailure(new Error("boom"), "serial", serial).heading).toBe(
      "Connection failed"
    );
    expect(classifyTestFailure({ code: "timeout", message: "t" }, "serial", serial).heading).toBe(
      "Timed out"
    );
    expect(classifyTestFailure({ code: "busy", message: "busy" }, "ssh").heading).toBe(
      "Connection failed"
    );
    expect(classifyTestFailure({ code: "refused", message: "r" }, "telnet").heading).toBe(
      "Connection refused"
    );
    expect(classifyTestFailure({ code: "auth_failed", message: "d" }, "ssh").heading).toBe(
      "Sign-in rejected"
    );
  });
});

describe("schemaFieldLabel (#6645)", () => {
  const schema = {
    groups: [
      {
        key: "connection",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "port", label: "Port", fieldType: { type: "text" }, required: false },
        ],
      },
    ],
  } as unknown as SettingsSchema;

  it("returns the label of the first key the schema has", () => {
    expect(schemaFieldLabel(schema, ["sshKeyPath", "port"])).toBe("Port");
  });

  it("returns null when the schema has none of the keys", () => {
    expect(schemaFieldLabel(schema, ["username"])).toBeNull();
    expect(schemaFieldLabel(undefined, ["host"])).toBeNull();
  });
});

describe("classifyTestFailure host keys (#6645)", () => {
  it("does not claim the user rejected an unanswered review", () => {
    const ssh = classifyTestFailure({ code: "host_key_untrusted", message: "not reviewed" }, "ssh");
    expect(ssh.heading).toBe("Host key not accepted");
    expect(ssh.raw).toBe("not reviewed");
    expect(classifyTestFailure({ code: "host_key_untrusted", message: "x" }, "rdp").heading).toBe(
      "Certificate not accepted"
    );
  });
});

// #8842: Test connection shows the same words as the connect overlay for a
// server that does not accept the sign-in method.
describe("classifyTestFailure — sign-in method not offered (#8842)", () => {
  it("names the accepted methods and points at the auth method", () => {
    const failure = classifyTestFailure(
      {
        code: "auth_failed",
        message: "Authentication failed: …",
        details: { authFailure: { reason: "methodNotOffered", acceptedMethods: ["publickey"] } },
      },
      "ssh",
      { authMethod: "password" }
    );
    expect(failure.heading).toBe("This server doesn't accept password sign-in");
    expect(failure.hint).toBe("It accepts: public key. Change how the connection signs in.");
    expect(failure.fields[0]).toBe("authMethod");
  });

  it("heads a wrong key passphrase 'Wrong passphrase'", () => {
    const failure = classifyTestFailure(
      {
        code: "auth_failed",
        message: "Authentication failed: …",
        details: { authFailure: { reason: "passphraseWrong", acceptedMethods: [] } },
      },
      "ssh",
      { authMethod: "key", keyPath: "~/.ssh/id_ed25519" }
    );
    expect(failure.heading).toBe("Wrong passphrase");
    expect(failure.hint).toContain("id_ed25519");
  });
});

describe("agentTestReachedText (#9358)", () => {
  it("names the SSH sign-in and says the agent is checked on connect (#10095)", () => {
    expect(agentTestReachedText({ host: "lab", port: 22, username: "ops" }, "Lab Agent")).toBe(
      "Signed in as ops on lab:22. The agent is checked when you connect."
    );
  });
});

describe("rejected sign-in wording by method (#10095, #10096)", () => {
  const rejected = { code: "auth_failed", message: "denied" };

  it.each([
    ["password", "The server rejected the sign-in. Check the user name and password."],
    [
      "agent",
      "The server accepted none of the keys in your ssh-agent. Check the user name, and that the key is loaded (ssh-add -l) and listed in the server's ~/.ssh/authorized_keys.",
    ],
    [
      "keyboard-interactive",
      "The server rejected the sign-in. Check the user name and the answers you gave.",
    ],
    [
      "key",
      "The server did not accept the key. Check that its public key is in the server's ~/.ssh/authorized_keys for this user.",
    ],
  ])("names only what %s signs in with", (authMethod, hint) => {
    const failure = classifyTestFailure(rejected, "ssh", { authMethod });
    expect(failure.hint).toBe(hint);
  });

  it("heads a rejected password sign-in like the connect overlay", () => {
    const failure = classifyTestFailure(rejected, "ssh", { authMethod: "password" });
    expect(failure.heading).toBe("Sign-in rejected");
  });

  it("tells the editor to press Test to review a host key, not to edit the connection", () => {
    const failure = classifyTestFailure(
      { code: "host_key_untrusted", message: "not accepted" },
      "ssh"
    );
    expect(failure.heading).toBe("Host key not accepted");
    expect(failure.hint).toContain("“Test”");
    expect(failure.hint).toContain("fix it here");
    expect(failure.hint).not.toMatch(/edit the connection/i);
  });
});
