import { describe, it, expect } from "vitest";
import { classifyAgentError } from "@/utils/classifyAgentError";
import {
  agentDropReason,
  agentFailureReason,
  agentFailureSteps,
  agentSetupFailedReason,
  agentSetupFailureError,
  agentUpdateRequiredReason,
} from "./agentFailureReason";
import { setupFailureToast } from "./agentSetupProgress";

const reason = (error: string) => agentFailureReason(classifyAgentError(error), "box.example");
const steps = (error: string) => reason(error).steps.map((s) => s.id);

describe("agentFailureReason (#6160)", () => {
  it("says why in a short sentence, with the next step, per kind of failure", () => {
    expect(reason("[thub-code:unreachable] connect timed out").text).toBe(
      "Host unreachable: box.example."
    );
    expect(steps("[thub-code:unreachable] x")).toEqual(["reconnect", "edit", "ping", "details"]);

    expect(reason("[thub-code:auth_failed] denied").text).toBe(
      "Sign-in rejected: box.example. The server rejected the sign-in. Check the user name, password or key."
    );
    expect(steps("[thub-code:auth_failed] denied")).toEqual(["edit", "details"]);

    expect(reason("[thub-code:agent_missing] not found").text).toBe(
      "The termiHub agent is not installed on box.example."
    );
    // A host without the agent is a next step, not an error to show (#6692).
    expect(steps("[thub-code:agent_missing] not found")).toEqual(["setup"]);
    expect(reason("[thub-code:agent_missing] not found").tone).toBe("info");
    expect(reason("[thub-code:unreachable] x").tone).toBe("error");

    expect(steps("[thub-code:agent_outdated] v1")).toEqual(["update", "details"]);
    expect(steps("[thub-code:already_connected] x")).toEqual(["force-reconnect", "details"]);
  });

  // One noun for another app on the same agent (#7127).
  it("calls another app on the same agent another termiHub", () => {
    expect(reason("[thub-code:already_connected] x").text).toBe(
      "Another termiHub is connected to this agent."
    );
  });

  // The SSH failures a terminal tab shows too use its heading's words, with
  // the same next steps as the tab (#6591).
  it("words the shared SSH failures as a terminal tab does, with its next steps", () => {
    expect(reason("[thub-code:refused] os error 61").text).toBe(
      "Connection refused by box.example."
    );
    expect(steps("[thub-code:refused] x")).toEqual(["reconnect", "edit", "details"]);

    expect(reason("[thub-code:dns] no such host").text).toBe("Host not found: box.example.");
    // A host that is not there is looked up or pinged next (#6833).
    expect(steps("[thub-code:dns] x")).toEqual(["edit", "dns-lookup", "details"]);

    expect(reason("[thub-code:timeout] timed out").text).toBe(
      "Timed out connecting to box.example."
    );
    expect(steps("[thub-code:timeout] x")).toEqual(["reconnect", "edit", "ping", "details"]);

    // This computer's ssh-agent, not the termiHub agent on the host (#9467).
    expect(reason("[thub-code:agent_auth_failed] SSH agent connect failed: x").text).toBe(
      "Your SSH key agent isn't running or has no keys on this computer."
    );
    expect(steps("[thub-code:agent_auth_failed] x")).toEqual([
      "ssh-agent-setup",
      "copy-command",
      "edit",
      "details",
    ]);

    expect(reason("[thub-code:host_key_untrusted] rejected").text).toBe(
      "You rejected the host key of box.example."
    );
    expect(steps("[thub-code:host_key_untrusted] x")).toEqual(["review-key", "edit", "details"]);

    // Revoked in known_hosts (#7818): not the user's reject, no Review key.
    expect(reason("[thub-code:host_key_revoked] revoked").text).toBe(
      "The host key of box.example is revoked in known_hosts."
    );
    expect(steps("[thub-code:host_key_revoked] x")).toEqual(["edit", "details"]);
  });

  it("names the refused key's type on a revoked host key (#7859)", () => {
    const error = classifyAgentError({
      code: "host_key_revoked",
      message: "revoked",
      details: { refusedHostKey: { keyType: "ssh-ed25519", fingerprint: "SHA256:abc" } },
    });
    expect(error.refusedHostKey).toEqual({ keyType: "ssh-ed25519", fingerprint: "SHA256:abc" });
    expect(agentFailureReason(error, "box.example").text).toBe(
      "The ssh-ed25519 host key of box.example is revoked in known_hosts."
    );
  });

  it("offers Edit connection for a key or proxy failure, not for the server's side", () => {
    expect(reason("[thub-code:key_unusable] x").text).toBe("The SSH key file can't be read.");
    expect(steps("[thub-code:key_unusable] x")).toEqual(["edit", "details"]);
    expect(reason("[thub-code:key_missing] x").text).toBe("SSH key file not found.");
    expect(steps("[thub-code:key_missing] x")).toEqual(["edit", "details"]);
    expect(steps("[thub-code:proxy_failed] x")).toEqual(["edit", "details"]);
    expect(steps("[thub-code:no_common_algorithm] x")).toEqual(["reconnect", "details"]);
    expect(steps("[thub-code:shell_refused] x")).toEqual(["reconnect", "details"]);
  });

  it("keeps an unknown code from an older or newer agent on its own message", () => {
    expect(reason("[thub-code:some_future_kind] Exec failed: odd")).toEqual({
      text: "Exec failed: odd",
      steps: [
        { id: "reconnect", label: "Reconnect" },
        { id: "details", label: "Show error" },
      ],
      tone: "error",
    });
  });

  it("shows an unclassified failure's own message, with its details", () => {
    expect(reason("Broken pipe (os error 32)")).toEqual({
      text: "Broken pipe (os error 32)",
      steps: [
        { id: "reconnect", label: "Reconnect" },
        { id: "details", label: "Show error" },
      ],
      tone: "error",
    });
  });

  it("names each step in words", () => {
    const labels = Object.fromEntries(
      [
        ...reason("[thub-code:unreachable] x").steps,
        ...reason("[thub-code:dns] x").steps,
        ...reason("[thub-code:agent_missing] x").steps,
        ...reason("[thub-code:agent_outdated] x").steps,
        ...reason("[thub-code:already_connected] x").steps,
        ...reason("[thub-code:host_key_untrusted] x").steps,
        ...reason("[thub-code:agent_auth_failed] x").steps,
      ].map((s) => [s.id, s.label])
    );
    expect(labels).toEqual({
      reconnect: "Reconnect",
      edit: "Edit remote agent",
      details: "Show error",
      setup: "Set up agent",
      update: "Update agent",
      "force-reconnect": "Force reconnect",
      "review-key": "Review key",
      "ssh-agent-setup": "Set up SSH agent",
      "copy-command": "Copy ssh-agent command",
      ping: "Ping host",
      "dns-lookup": "Look up host",
    });
  });

  it("names the host it mentions, so the row keeps it on one line (#6392)", () => {
    expect(reason("[thub-code:unreachable] x").host).toBe("box.example");
    expect(reason("[thub-code:agent_outdated] x").host).toBe("box.example");
    expect(reason("[thub-code:second_factor_failed] x").host).toBeUndefined();
    expect(reason("Broken pipe (os error 32)").host).toBeUndefined();
  });
});

// A failed or dropped agent offers Reconnect by the rule a service row's
// Retry follows (#8415): only when no step fixes the failure.
describe("Reconnect on the reason line (#9167)", () => {
  it("leads with Reconnect for the failures trying again usually fixes", () => {
    for (const code of ["timeout", "unreachable", "refused"]) {
      expect(steps(`[thub-code:${code}] x`)[0], code).toBe("reconnect");
    }
    // An unclassified drop, as a reconnect that gave up leaves it.
    expect(steps("Connection timed out after 3 attempts")).toEqual(["reconnect", "details"]);
    expect(reason("[thub-code:timeout] x").steps[0].label).toBe("Reconnect");
  });

  it("keeps Edit and Ping after it", () => {
    expect(steps("[thub-code:timeout] x")).toEqual(["reconnect", "edit", "ping", "details"]);
    expect(steps("[thub-code:unreachable] x")).toEqual(["reconnect", "edit", "ping", "details"]);
  });

  it("leaves it out where a step fixes the failure and trying again cannot help", () => {
    for (const code of [
      "agent_missing",
      "agent_outdated",
      "host_key_revoked",
      "auth_failed",
      "host_key_untrusted",
      "agent_auth_failed",
      "already_connected",
      "dns",
      "key_unusable",
      "key_missing",
      "proxy_failed",
    ]) {
      expect(steps(`[thub-code:${code}] x`), code).not.toContain("reconnect");
    }
  });

  it("offers the same steps to the error dialog", () => {
    expect(agentFailureSteps(classifyAgentError("[thub-code:timeout] x"))).toEqual([
      "reconnect",
      "edit",
      "ping",
    ]);
  });

  it("says a drop with no error was lost, with Reconnect only", () => {
    expect(agentDropReason("box.example")).toEqual({
      text: "Lost the connection to box.example.",
      host: "box.example",
      steps: [{ id: "reconnect", label: "Reconnect" }],
      tone: "error",
    });
    expect(agentDropReason("").text).toBe("Lost the connection.");
  });
});

describe("agentUpdateRequiredReason (#8268)", () => {
  it("says a connected agent needs an update, as a failed connect to an outdated one does", () => {
    const required = agentUpdateRequiredReason("box.example");
    expect(required.text).toBe(reason("[thub-code:agent_outdated] x").text);
    expect(required.host).toBe("box.example");
    expect(required.tone).toBe("error");
    expect(required.steps).toEqual([{ id: "update", label: "Update agent" }]);
  });
});

describe("agentSetupFailedReason (#9168)", () => {
  it("says the setup failed in the setup toast's words, with Set up again leading", () => {
    const failure = { message: "HTTP 404", failureKind: "notPublished" as const };
    const line = agentSetupFailedReason(failure);
    const toastReason = setupFailureToast("Edge", failure.failureKind, failure.message).reason;
    expect(line.text).toBe(`Setup failed: ${toastReason}.`);
    expect(line.text).toBe("Setup failed: No agent build is published for this version.");
    expect(line.tone).toBe("error");
    // Set up again fixes it: no Reconnect before it; the full error last.
    expect(line.steps).toEqual([
      { id: "setup", label: "Set up again" },
      { id: "details", label: "Show error" },
    ]);
  });

  it("says the raw text when the failure has no plain kind", () => {
    expect(agentSetupFailedReason({ message: "install.sh: exit 3" }).text).toBe(
      "Setup failed: install.sh: exit 3."
    );
    expect(agentSetupFailedReason({ message: "Disk quota exceeded!" }).text).toBe(
      "Setup failed: Disk quota exceeded!"
    );
    expect(agentSetupFailedReason({ message: "" }).text).toBe("The agent setup failed.");
  });

  it("Show error shows the plain kind, its next step and the backend's text", () => {
    const error = agentSetupFailureError({ message: "HTTP 404", failureKind: "notPublished" });
    expect(error.title).toBe("No agent build is published for this version");
    expect(error.message).toMatch(/^Use a local file/);
    expect(error.rawError).toBe("HTTP 404");
  });
});

// #10131: a rejected sign-in says which credential failed, in a terminal's
// words, and a secret typed wrong is typed again from the row.
describe("agentFailureReason — a rejected sign-in by cause (#10131)", () => {
  const rejected = (authFailure?: unknown) => ({
    code: "auth_failed",
    message: "Authentication failed",
    ...(authFailure ? { details: { authFailure } } : {}),
  });
  const signIn = (authMethod: string) => ({ authMethod, keyPath: "~/.ssh/id_ed25519" });
  const of = (error: unknown, authMethod: string) =>
    agentFailureReason(classifyAgentError(error, signIn(authMethod)), "box.example");

  it("a wrong password: Sign-in rejected, and Sign in again… leads", () => {
    const r = of(rejected(), "password");
    expect(r.text).toBe(
      "Sign-in rejected: box.example. The server rejected the sign-in. Check the user name and password."
    );
    expect(r.steps.map((s) => s.id)).toEqual(["sign-in-again", "edit", "details"]);
    expect(r.steps[0]?.label).toBe("Sign in again…");
  });

  it("a wrong passphrase: names the key, and Sign in again… leads", () => {
    const r = of(rejected({ reason: "passphraseWrong", acceptedMethods: [] }), "key");
    expect(r.text).toBe(
      "Wrong passphrase. The passphrase doesn't unlock the key id_ed25519. Enter the key's passphrase again."
    );
    expect(r.steps.map((s) => s.id)).toEqual(["sign-in-again", "edit", "details"]);
  });

  it("a method the server refuses: says what it accepts, and Edit leads", () => {
    const r = of(
      rejected({ reason: "methodNotOffered", acceptedMethods: ["publickey"] }),
      "password"
    );
    expect(r.text).toBe(
      "This server doesn't accept password sign-in: box.example. It accepts: public key. Change how the connection signs in."
    );
    expect(r.steps.map((s) => s.id)).toEqual(["edit", "details"]);
  });

  it("a key the server refuses: Key not accepted, and Edit leads", () => {
    const r = of(rejected({ reason: "keyRefused", acceptedMethods: ["publickey"] }), "key");
    expect(r.text).toBe(
      "Key not accepted: box.example. The server did not accept the key. Check that its public key is in the server's ~/.ssh/authorized_keys for this user."
    );
    expect(r.steps.map((s) => s.id)).toEqual(["edit", "details"]);
  });

  it("the error dialog offers the same steps", () => {
    expect(agentFailureSteps(classifyAgentError(rejected(), signIn("password")))).toEqual([
      "sign-in-again",
      "edit",
    ]);
  });
});
