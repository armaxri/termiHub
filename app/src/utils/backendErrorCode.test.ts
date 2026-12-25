import { describe, it, expect } from "vitest";
import {
  AUTH_FAILED_CODE,
  parseBackendError,
  isAuthFailure,
  isSecondFactorFailure,
  isAgentTransportClosed,
  isAgentReportedError,
  backendErrorMessage,
  isSessionEndedError,
  authFailureSecretCanHelp,
} from "./backendErrorCode";

describe("backendErrorCode", () => {
  it("extracts the code and strips the marker for display", () => {
    const parsed = parseBackendError("[thub-code:auth_failed] Authentication failed");
    expect(parsed.code).toBe(AUTH_FAILED_CODE);
    expect(parsed.message).toBe("Authentication failed");
  });

  it("reads the marker from an Error's message", () => {
    const parsed = parseBackendError(new Error("[thub-code:auth_failed] boom"));
    expect(parsed.code).toBe(AUTH_FAILED_CODE);
    expect(parsed.message).toBe("boom");
  });

  it("tells a rejected one-time code apart from a credential rejection (#3376)", () => {
    const secondFactor = {
      code: "second_factor_failed",
      message: "Verification code rejected — try again",
      details: null,
    };
    // A mistyped OTP is never an auth failure — that is what keeps the
    // stored-credential discard from firing.
    expect(isSecondFactorFailure(secondFactor)).toBe(true);
    expect(isAuthFailure(secondFactor)).toBe(false);
    const authFailed = { code: "auth_failed", message: "Authentication failed", details: null };
    expect(isSecondFactorFailure(authFailed)).toBe(false);
    expect(isAuthFailure(authFailed)).toBe(true);
  });

  it("returns no code and the raw message when unmarked", () => {
    const parsed = parseBackendError("SSH error: Connection failed: timed out");
    expect(parsed.code).toBeUndefined();
    expect(parsed.message).toBe("SSH error: Connection failed: timed out");
  });

  it("detects auth failure regardless of the human message language", () => {
    // A localized / reworded remote message that no English substring test
    // would match — the typed code still identifies it.
    expect(isAuthFailure("[thub-code:auth_failed] Authentifizierung fehlgeschlagen")).toBe(true);
    expect(isAuthFailure("[thub-code:auth_failed] 認証に失敗しました")).toBe(true);
  });

  it("does NOT report auth failure for a non-auth error, even one mentioning auth", () => {
    // The inverse mis-fire: a transport error whose text
    // happens to contain "auth failed" must never be treated as a rejection.
    expect(isAuthFailure("SSH error: ssh-agent auth failed: broken pipe")).toBe(false);
    expect(isAuthFailure("SSH error: Password auth failed: connection reset")).toBe(false);
    expect(isAuthFailure(new Error("Authentication failed"))).toBe(false);
  });

  it("strips the marker for display messages", () => {
    expect(backendErrorMessage("[thub-code:auth_failed] Authentication failed")).toBe(
      "Authentication failed"
    );
    expect(backendErrorMessage("plain message")).toBe("plain message");
  });

  describe("structured envelope", () => {
    it("reads the code and message from the structured object shape", () => {
      const parsed = parseBackendError({
        code: "auth_failed",
        message: "Authentication failed",
        details: null,
      });
      expect(parsed.code).toBe(AUTH_FAILED_CODE);
      expect(parsed.message).toBe("Authentication failed");
    });

    it("takes the envelope message verbatim (backend already stripped the marker)", () => {
      const parsed = parseBackendError({
        code: "unreachable",
        message: "Connection failed: Connection refused",
      });
      expect(parsed.code).toBe("unreachable");
      expect(parsed.message).toBe("Connection failed: Connection refused");
      expect(parsed.message).not.toContain("[thub-code:");
    });

    it("detects auth failure from the object shape regardless of language", () => {
      expect(
        isAuthFailure({ code: "auth_failed", message: "Authentifizierung fehlgeschlagen" })
      ).toBe(true);
    });

    it("does not misread a plain Error carrying a message as a structured envelope", () => {
      // An Error has a string `message` but no string `code`, so it stays on the
      // legacy path and its marker is parsed from the message text.
      const parsed = parseBackendError(new Error("[thub-code:auth_failed] boom"));
      expect(parsed.code).toBe(AUTH_FAILED_CODE);
      expect(parsed.message).toBe("boom");
    });

    it("exposes the display message for the object shape via backendErrorMessage", () => {
      expect(
        backendErrorMessage({ code: "spawn_failed", message: "Failed to spawn terminal: x" })
      ).toBe("Failed to spawn terminal: x");
    });
  });

  describe("isAgentTransportClosed (#2840)", () => {
    it("is true only for the structured agent_transport_closed code", () => {
      expect(
        isAgentTransportClosed({
          code: "agent_transport_closed",
          message: "Remote agent error: Agent connection lost",
        })
      ).toBe(true);
      expect(
        isAgentTransportClosed({
          code: "remote_error",
          message: "Remote agent error: Agent connection lost",
        })
      ).toBe(false);
    });

    it("never classifies by message text", () => {
      expect(isAgentTransportClosed(new Error("Agent connection lost"))).toBe(false);
      expect(isAgentTransportClosed("connection closed")).toBe(false);
    });
  });

  describe("agent request failure kinds (#3959)", () => {
    const closed = { code: "agent_transport_closed", message: "Remote agent error: lost" };
    const timedOut = {
      code: "agent_timeout",
      message: "Remote agent error: Agent request timed out after 60s",
    };
    const reported = { code: "remote_error", message: "Remote agent error: update refused" };

    it("tells a timeout, a transport close and an agent-reported error apart by code", () => {
      expect(isAgentReportedError(reported)).toBe(true);
      expect(isAgentReportedError(timedOut)).toBe(false);
      expect(isAgentReportedError(closed)).toBe(false);

      expect(isAgentTransportClosed(timedOut)).toBe(false);
    });

    it("never classifies by message text", () => {
      expect(isAgentReportedError("Remote agent error: update refused")).toBe(false);
    });
  });
});

describe("isSessionEndedError (#5384)", () => {
  it("is true for session_not_found from a session already dropped", () => {
    expect(
      isSessionEndedError({ code: "session_not_found", message: "Session not found: abc" })
    ).toBe(true);
  });

  it("is true for write_failed on a disconnected session", () => {
    expect(
      isSessionEndedError({
        code: "write_failed",
        message: "Failed to write to terminal: session disconnected",
      })
    ).toBe(true);
  });

  it("is false for other codes and for uncoded errors", () => {
    expect(isSessionEndedError({ code: "resize_failed", message: "nope" })).toBe(false);
    expect(isSessionEndedError(new Error("Session not found: abc"))).toBe(false);
    expect(isSessionEndedError("boom")).toBe(false);
  });
});

describe("refused host key (#7859)", () => {
  const key = { keyType: "ssh-ed25519", fingerprint: "SHA256:abc" };

  it("reads the refused key from the envelope's details", () => {
    const parsed = parseBackendError({
      code: "host_key_revoked",
      message: "The host key of h:22 is marked as revoked",
      details: { refusedHostKey: key },
    });
    expect(parsed).toEqual({
      code: "host_key_revoked",
      message: "The host key of h:22 is marked as revoked",
      refusedHostKey: key,
    });
  });

  it("carries none for null or malformed details", () => {
    for (const details of [null, {}, { refusedHostKey: { keyType: "x" } }, "nope"]) {
      expect(
        parseBackendError({ code: "c", message: "m", details }).refusedHostKey
      ).toBeUndefined();
    }
  });
});

// #8841, #8842: an SSH sign-in failure's cause rides in the envelope details.
describe("backendErrorCode — SSH auth failure cause", () => {
  const envelope = (authFailure: unknown, code = "auth_failed") => ({
    code,
    message: "Authentication failed: …",
    details: { authFailure },
  });

  it("reads a well-formed cause from an auth_failed envelope", () => {
    const parsed = parseBackendError(
      envelope({ reason: "methodNotOffered", acceptedMethods: ["publickey"] })
    );
    expect(parsed.authFailure).toEqual({
      reason: "methodNotOffered",
      acceptedMethods: ["publickey"],
    });
    expect(isAuthFailure(envelope({ reason: "keyRefused", acceptedMethods: [] }))).toBe(true);
  });

  it("ignores a malformed cause, and one on another code", () => {
    for (const bad of [
      { reason: "bogus", acceptedMethods: [] },
      { reason: "keyRefused" },
      { reason: "keyRefused", acceptedMethods: [1] },
      null,
      "keyRefused",
    ]) {
      expect(parseBackendError(envelope(bad)).authFailure).toBeUndefined();
    }
    expect(
      parseBackendError(envelope({ reason: "keyRefused", acceptedMethods: [] }, "timeout"))
        .authFailure
    ).toBeUndefined();
  });

  it("says a new secret can help only for a wrong secret or an unknown cause", () => {
    expect(
      authFailureSecretCanHelp(envelope({ reason: "passphraseWrong", acceptedMethods: [] }))
    ).toBe(true);
    expect(authFailureSecretCanHelp("[thub-code:auth_failed] Authentication failed")).toBe(true);
    expect(
      authFailureSecretCanHelp(envelope({ reason: "keyRefused", acceptedMethods: ["publickey"] }))
    ).toBe(false);
    expect(
      authFailureSecretCanHelp(
        envelope({ reason: "methodNotOffered", acceptedMethods: ["publickey"] })
      )
    ).toBe(false);
    expect(authFailureSecretCanHelp({ code: "timeout", message: "x" })).toBe(false);
  });
});

// #8889: the jump host a connect failed at rides in the envelope details.
describe("backendErrorCode — failing jump host", () => {
  const envelope = (jumpHost: unknown, code = "refused") => ({
    code,
    message: "Jump host hop 1 (bastion:22): refused",
    details: { jumpHost },
  });

  it("reads a well-formed hop next to the failure's own code", () => {
    const parsed = parseBackendError(
      envelope({ hop: 0, host: "bastion", port: 22, authRejected: false })
    );
    expect(parsed.code).toBe("refused");
    expect(parsed.jumpHost).toEqual({ hop: 0, host: "bastion", port: 22, authRejected: false });
  });

  it("never makes a hop's rejected sign-in the target's auth failure", () => {
    const error = envelope(
      { hop: 0, host: "bastion", port: 22, authRejected: true },
      "spawn_failed"
    );
    expect(parseBackendError(error).jumpHost?.authRejected).toBe(true);
    expect(isAuthFailure(error)).toBe(false);
  });

  it("ignores a malformed hop", () => {
    for (const bad of [
      { hop: -1, host: "b", port: 22 },
      { hop: 0.5, host: "b", port: 22 },
      { hop: 0, port: 22 },
      { hop: 0, host: "b" },
      null,
      "bastion",
    ]) {
      expect(parseBackendError(envelope(bad)).jumpHost).toBeUndefined();
    }
  });
});
