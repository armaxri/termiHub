import { describe, it, expect } from "vitest";
import {
  AGENT_UPDATE_FAILURE_KINDS,
  agentUpdateFailureKind,
  describeAgentUpdateFailure,
} from "./agentUpdateError";

const CTX = { agentName: "prod-box", restoredVersion: "0.3.0" };

describe("agentUpdateFailureKind (#7126)", () => {
  it("reads the agent's refusals from the typed IPC code", () => {
    expect(agentUpdateFailureKind({ code: "update_signature_rejected", message: "x" })).toBe(
      "signature"
    );
    expect(agentUpdateFailureKind({ code: "update_downgrade_refused", message: "x" })).toBe(
      "downgrade"
    );
    expect(agentUpdateFailureKind({ code: "update_unauthorized", message: "x" })).toBe(
      "unauthorized"
    );
  });

  it("never reads the kind from the message text", () => {
    expect(
      agentUpdateFailureKind({ code: "remote_error", message: "Update signature rejected: bad" })
    ).toBe("failed");
    expect(agentUpdateFailureKind(new Error("Update signature rejected"))).toBe("failed");
    expect(agentUpdateFailureKind("boom")).toBe("failed");
  });
});

describe("describeAgentUpdateFailure (#7126)", () => {
  it.each(AGENT_UPDATE_FAILURE_KINDS)(
    "gives %s a Couldn't title, one sentence and one next step",
    (kind) => {
      const copy = describeAgentUpdateFailure(kind, CTX);
      // docs/copy-style.md "Error toasts": the title says what did not happen.
      expect(copy.title).toMatch(/^Couldn't /);
      expect(copy.title).not.toMatch(/^(Failed to|Could not)/);
      expect(copy.summary).toMatch(/\.$/);
      expect(copy.nextStep).toMatch(/\.$/);
      // No raw agent phrasing or jargon.
      const text = `${copy.title} ${copy.summary} ${copy.nextStep}`;
      expect(text).not.toMatch(/swap|disconnect|token|policy|Remote agent error/i);
    }
  );

  it("keeps a refused signature distinct and never offers to retry it", () => {
    const copy = describeAgentUpdateFailure("signature", CTX);
    expect(copy.title).toBe("Couldn't verify the update");
    expect(copy.summary).toContain("signature");
    expect(copy.summary).toContain("Nothing was changed.");
    expect(copy.retryable).toBe(false);
    for (const kind of AGENT_UPDATE_FAILURE_KINDS.filter((k) => k !== "signature")) {
      expect(describeAgentUpdateFailure(kind, CTX).title).not.toBe(copy.title);
    }
  });

  it("offers Retry only for an unexplained failure", () => {
    expect(
      AGENT_UPDATE_FAILURE_KINDS.filter((k) => describeAgentUpdateFailure(k, CTX).retryable)
    ).toEqual(["failed"]);
  });

  it("tells the user to reconnect for a refused downgrade or a missing permission", () => {
    expect(describeAgentUpdateFailure("downgrade", CTX).nextStep).toBe(
      "Reconnect to the agent and try again."
    );
    expect(describeAgentUpdateFailure("unauthorized", CTX).summary).toBe(
      "termiHub isn't allowed to update this agent over this connection."
    );
  });

  it("names both versions when the update installed another version (#7668)", () => {
    expect(
      describeAgentUpdateFailure("versionMismatch", {
        agentName: "x",
        installedVersion: "0.2.9",
        expectedVersion: "0.3.0",
      }).summary
    ).toBe("The agent now reports v0.2.9 instead of v0.3.0.");
    expect(describeAgentUpdateFailure("versionMismatch", { agentName: "x" }).summary).toBe(
      "The agent now reports a different version than the update installs."
    );
  });

  it("names the version that runs again after a rollback", () => {
    expect(describeAgentUpdateFailure("rolledBack", CTX).summary).toBe(
      "The new version did not start; v0.3.0 is running again."
    );
    expect(describeAgentUpdateFailure("rolledBack", { agentName: "x" }).summary).toBe(
      "The new version did not start; the previous version is running again."
    );
  });

  it("uses the reason for an unexplained failure, as one sentence", () => {
    expect(
      describeAgentUpdateFailure("failed", { agentName: "x", reason: "Disk full." }).summary
    ).toBe("Disk full.");
    expect(
      describeAgentUpdateFailure("failed", {
        agentName: "x",
        reason: "Remote agent error: Failed to apply update: no space left on device",
      }).summary
    ).toBe("No space left on device.");
    expect(describeAgentUpdateFailure("failed", { agentName: "x" }).summary).toBe(
      "The update did not finish."
    );
  });
});
