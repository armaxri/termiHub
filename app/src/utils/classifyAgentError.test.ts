import { describe, it, expect } from "vitest";
import { classifyAgentError } from "./classifyAgentError";
import { connectionErrorHint } from "./connectionErrorHints";
import { getPlatform } from "./platform";
import { sshAgentStartCommand } from "./sshAgentSetup";

describe("classifyAgentError", () => {
  // Code-driven classification: every
  // agent-connect error the backend produces for these categories carries a
  // stable, locale-independent `IpcErrorCode`, so classification keys off the
  // code alone — no English-substring sniffing.

  // The structured IPC error envelope `{ code, message, details }` is the shape
  // `TerminalError` serializes to. Each category classifies purely by its code,
  // and the human `message` is surfaced verbatim as `rawError`.
  describe("classifies the structured envelope by code", () => {
    const cases: Array<{
      code: string;
      category: string;
      title: string;
      // A localized/reworded message no English substring test would match.
      localized: string;
    }> = [
      {
        code: "unreachable",
        category: "unreachable",
        title: "Host unreachable",
        localized: "Verbindung fehlgeschlagen: Zeitüberschreitung",
      },
      {
        code: "auth_failed",
        category: "auth-failure",
        title: "Sign-in rejected",
        localized: "認証に失敗しました",
      },
      {
        code: "second_factor_failed",
        category: "second-factor-failure",
        title: "Verification failed",
        localized: "Bestätigungscode abgelehnt",
      },
      {
        code: "agent_missing",
        category: "agent-missing",
        title: "Agent not installed",
        localized: "Ausführung fehlgeschlagen: Datei nicht gefunden",
      },
      {
        code: "agent_outdated",
        category: "agent-outdated",
        title: "Agent update required",
        localized: "Initialisierung abgelehnt: nicht unterstützte Version",
      },
      {
        code: "already_connected",
        category: "already-connected",
        title: "Already connected",
        localized: "エージェントは既に接続されています",
      },
    ];

    it.each(cases)("maps { code: $code } to $category", ({ code, category, title, localized }) => {
      const result = classifyAgentError({ code, message: localized, details: null });
      expect(result.category).toBe(category);
      expect(result.title).toBe(title);
      expect(result.rawError).toBe(localized);
    });
  });

  // The legacy flat string `[thub-code:<code>] <message>` is still read via the
  // dual-read parser, so classification is identical to the envelope form and
  // the marker is always stripped from the displayed raw error.
  describe("classifies the legacy string marker by code", () => {
    const cases: Array<{ code: string; category: string; title: string; localized: string }> = [
      {
        code: "unreachable",
        category: "unreachable",
        title: "Host unreachable",
        localized: "Verbindung fehlgeschlagen: Zeitüberschreitung",
      },
      {
        code: "auth_failed",
        category: "auth-failure",
        title: "Sign-in rejected",
        localized: "認証に失敗しました",
      },
      {
        code: "agent_missing",
        category: "agent-missing",
        title: "Agent not installed",
        localized: "Ausführung fehlgeschlagen: Datei nicht gefunden",
      },
      {
        code: "agent_outdated",
        category: "agent-outdated",
        title: "Agent update required",
        localized: "Initialisierung abgelehnt: nicht unterstützte Version",
      },
      {
        code: "already_connected",
        category: "already-connected",
        title: "Already connected",
        localized: "エージェントは既に接続されています",
      },
    ];

    it.each(cases)(
      "maps [thub-code:$code] to $category",
      ({ code, category, title, localized }) => {
        const result = classifyAgentError(`[thub-code:${code}] ${localized}`);
        expect(result.category).toBe(category);
        expect(result.title).toBe(title);
        // The marker is stripped from the raw error shown in the dialog.
        expect(result.rawError).toBe(localized);
        expect(result.rawError).not.toContain("thub-code");
      }
    );

    it("wraps the real backend ConnectionFailed rendering (marker mid-message)", () => {
      // TerminalError::ConnectionFailed renders "Connection failed: [marker] {e}".
      const result = classifyAgentError(
        "Connection failed: [thub-code:unreachable] Connection refused (os error 111)"
      );
      expect(result.category).toBe("unreachable");
      expect(result.rawError).not.toContain("thub-code");
    });
  });

  it("classifies a typed auth-failure code regardless of message language", () => {
    const result = classifyAgentError("[thub-code:auth_failed] Authentifizierung fehlgeschlagen");
    expect(result.category).toBe("auth-failure");
    expect(result.title).toBe("Sign-in rejected");
    // The machine marker is stripped from the raw error shown in the dialog.
    expect(result.rawError).toBe("Authentifizierung fehlgeschlagen");
    expect(result.rawError).not.toContain("thub-code");
  });

  it("preserves the raw (marker-stripped) message for display", () => {
    const result = classifyAgentError({
      code: "auth_failed",
      message: "Authentication failed",
      details: null,
    });
    expect(result.rawError).toBe("Authentication failed");
  });

  it("handles Error objects carrying a legacy marker", () => {
    const result = classifyAgentError(
      new Error("Connection failed: [thub-code:unreachable] timeout")
    );
    expect(result.category).toBe("unreachable");
  });

  // Now that every producer emits a code, an error carrying no recognized code
  // is the only path to "unknown": it surfaces the raw message under a generic
  // title rather than being guessed at from English substrings.
  describe("uncoded / unrecognized errors fall through to unknown", () => {
    it("classifies an uncoded plain string as unknown", () => {
      const result = classifyAgentError("Something unexpected");
      expect(result.category).toBe("unknown");
      expect(result.title).toBe("Connection failed");
      expect(result.message).toBe("Something unexpected");
      expect(result.rawError).toBe("Something unexpected");
    });

    it("does NOT guess a category from English substrings (fallback retired)", () => {
      // These strings would have been substring-matched before Phase 3; with the
      // fallback retired an uncoded error is classified as unknown, never guessed.
      expect(classifyAgentError("SSH error: Connection failed: refused").category).toBe("unknown");
      expect(classifyAgentError("SSH error: Password auth failed: nope").category).toBe("unknown");
      expect(classifyAgentError("Remote agent error: Exec failed: nope").category).toBe("unknown");
      expect(classifyAgentError("Remote agent error: Initialize rejected: bad").category).toBe(
        "unknown"
      );
      expect(classifyAgentError("Remote agent error: Agent x is already connected").category).toBe(
        "unknown"
      );
    });

    it("classifies an unrecognized (future) code as unknown", () => {
      // A code that is not one of the classified categories must not be forced
      // into one — it falls through to the generic unknown default.
      const result = classifyAgentError({
        code: "internal_error",
        message: "boom",
        details: null,
      });
      expect(result.category).toBe("unknown");
      expect(result.title).toBe("Connection failed");
      expect(result.message).toBe("boom");
    });

    it("surfaces an agent request timeout as its raw message, like remote_error (#3959)", () => {
      const result = classifyAgentError({
        code: "agent_timeout",
        message: "Remote agent error: Agent request timed out after 60s",
        details: null,
      });
      expect(result.category).toBe("unknown");
      expect(result.message).toBe("Remote agent error: Agent request timed out after 60s");
    });

    it("classifies an unknown code marker as unknown", () => {
      const result = classifyAgentError("[thub-code:some_future_code] Connection failed: refused");
      expect(result.category).toBe("unknown");
      // The marker is still stripped from the displayed message.
      expect(result.rawError).not.toContain("thub-code");
    });
  });

  // The SSH connect failures a terminal tab shows too are worded from the
  // shared catalog with the SSH family (#6591): the same heading and hint.
  describe("words shared SSH failures from the connection-failure catalog (#6591)", () => {
    const cases: Array<{ code: string; category: string; kind: string; title: string }> = [
      { code: "timeout", category: "timeout", kind: "timeout", title: "Timed out" },
      { code: "refused", category: "refused", kind: "refused", title: "Connection refused" },
      { code: "dns", category: "dns", kind: "dns", title: "Host not found" },
      {
        code: "unreachable",
        category: "unreachable",
        kind: "unreachable",
        title: "Host unreachable",
      },
      { code: "auth_failed", category: "auth-failure", kind: "auth", title: "Sign-in rejected" },
      {
        code: "agent_auth_failed",
        category: "agent-auth",
        kind: "agent-auth",
        title: "SSH agent not ready",
      },
      {
        code: "host_key_untrusted",
        category: "host-key-rejected",
        kind: "host-key-rejected",
        title: "You rejected the host key",
      },
      {
        code: "host_key_revoked",
        category: "host-key-revoked",
        kind: "host-key-revoked",
        title: "This server's host key has been revoked",
      },
      {
        code: "key_unusable",
        category: "connect-failure",
        kind: "key-unusable",
        title: "The SSH key file can't be read",
      },
    ];

    it.each(cases)("maps $code to $category", ({ code, category, kind, title }) => {
      const result = classifyAgentError({ code, message: "raw text", details: null });
      expect(result.category).toBe(category);
      expect(result.kind).toBe(kind);
      expect(result.title).toBe(title);
      expect(result.rawError).toBe("raw text");
    });

    it("uses the terminal tab's hint as the message", () => {
      const ssh = (code: string, kind: Parameters<typeof connectionErrorHint>[1]) => ({
        message: classifyAgentError({ code, message: "x", details: null }).message,
        hint: connectionErrorHint("ssh", kind, getPlatform())?.text,
      });
      for (const [code, kind] of [
        ["timeout", "timeout"],
        ["refused", "refused"],
        ["dns", "dns"],
        ["unreachable", "unreachable"],
        ["auth_failed", "auth"],
        ["agent_auth_failed", "agent-auth"],
        ["host_key_untrusted", "host-key-rejected"],
      ] as const) {
        const { message, hint } = ssh(code, kind);
        expect(message).toBe(hint);
      }
      expect(classifyAgentError("[thub-code:auth_failed] x").message).toBe(
        "The server rejected the sign-in. Check the user name, password or key."
      );
    });

    it("carries the ssh-agent start command a terminal tab offers", () => {
      const result = classifyAgentError("[thub-code:agent_auth_failed] SSH agent connect failed");
      expect(result.hint?.command).toBe(sshAgentStartCommand(getPlatform()));
    });

    it("keeps agent-only failures off the shared kinds", () => {
      const result = classifyAgentError("[thub-code:agent_missing] x");
      expect(result.kind).toBe("other");
      expect(result.hint).toBeNull();
    });
  });
});

describe("agent-outdated wording (#7127)", () => {
  it("says Update agent, never re-deploy or reinstall", () => {
    const result = classifyAgentError("[thub-code:agent_outdated] unsupported version");
    expect(result.title).toBe("Agent update required");
    expect(result.message).toBe(
      "The agent on this machine does not work with this termiHub. Update the agent to connect."
    );
    expect(`${result.title} ${result.message}`).not.toMatch(/deploy|reinstall/i);
  });
});

// #10131: an agent's own sign-in method words a rejected sign-in as a terminal
// on that host does.
describe("classifyAgentError — the agent's sign-in method (#10131)", () => {
  const rejected = (authFailure?: unknown) => ({
    code: "auth_failed",
    message: "Authentication failed",
    ...(authFailure ? { details: { authFailure } } : {}),
  });

  it("heads a refused key and hints the method's fix", () => {
    const key = classifyAgentError(rejected(), { authMethod: "key", keyPath: "~/.ssh/id_rsa" });
    expect(key.title).toBe("Key not accepted");
    expect(key.authMethod).toBe("key");
    const password = classifyAgentError(rejected(), { authMethod: "password" });
    expect(password.title).toBe("Sign-in rejected");
    expect(password.message).toBe(
      "The server rejected the sign-in. Check the user name and password."
    );
  });

  it("names the key a wrong passphrase does not unlock", () => {
    const result = classifyAgentError(
      rejected({ reason: "passphraseWrong", acceptedMethods: [] }),
      {
        authMethod: "key",
        keyPath: "~/.ssh/id_rsa",
      }
    );
    expect(result.kind).toBe("auth-passphrase");
    expect(result.title).toBe("Wrong passphrase");
    expect(result.message).toBe(
      "The passphrase doesn't unlock the key id_rsa. Enter the key's passphrase again."
    );
  });

  it("heads a refused method by the agent's method", () => {
    const result = classifyAgentError(
      rejected({ reason: "methodNotOffered", acceptedMethods: [] }),
      {
        authMethod: "password",
      }
    );
    expect(result.title).toBe("This server doesn't accept password sign-in");
  });
});
