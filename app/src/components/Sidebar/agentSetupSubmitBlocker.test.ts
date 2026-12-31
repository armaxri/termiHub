import { describe, it, expect } from "vitest";
import { agentSetupSubmitBlocker, type AgentSetupSubmitState } from "./agentSetupSubmitBlocker";

const READY: AgentSetupSubmitState = {
  binarySource: "github",
  archSelected: true,
  branchName: "",
  branchBuildsAllowed: false,
  localBinaryPath: "",
  localCheck: null,
  allowUnverified: false,
  mismatchedBuild: false,
  allowMismatch: false,
};

describe("agentSetupSubmitBlocker (#8519)", () => {
  it("says file, never binary (#9962)", () => {
    const local = { ...READY, binarySource: "local" as const, archSelected: false };
    for (const s of [local, { ...local, localBinaryPath: "/tmp/agent" }]) {
      expect(agentSetupSubmitBlocker(s)).not.toMatch(/binary/i);
    }
  });

  it("has no blocker for a ready download", () => {
    expect(agentSetupSubmitBlocker(READY)).toBeNull();
  });

  it("asks for a build when none is selected", () => {
    expect(agentSetupSubmitBlocker({ ...READY, archSelected: false })).toBe(
      "Select a build for the host."
    );
  });

  it("asks for the branch of a branch build", () => {
    const branch = { ...READY, binarySource: "branch" as const, branchBuildsAllowed: true };
    expect(agentSetupSubmitBlocker(branch)).toBe("Enter the branch to build from.");
    expect(agentSetupSubmitBlocker({ ...branch, branchName: "feature/x" })).toBeNull();
  });

  it("asks to confirm a build for another processor", () => {
    const mismatch = { ...READY, mismatchedBuild: true };
    expect(agentSetupSubmitBlocker(mismatch)).toBe("Confirm the build for another processor.");
    expect(agentSetupSubmitBlocker({ ...mismatch, allowMismatch: true })).toBeNull();
  });

  it("walks a local file through path, verdict and confirmation", () => {
    const local = { ...READY, binarySource: "local" as const, archSelected: false };
    expect(agentSetupSubmitBlocker(local)).toBe("Choose the agent file to install.");
    const picked = { ...local, localBinaryPath: "/tmp/agent" };
    expect(agentSetupSubmitBlocker(picked)).toBe("Confirm the unverified file above.");
    expect(agentSetupSubmitBlocker({ ...picked, allowUnverified: true })).toBeNull();
    expect(agentSetupSubmitBlocker({ ...picked, localCheck: { status: "verified" } })).toBeNull();
    expect(
      agentSetupSubmitBlocker({
        ...picked,
        allowUnverified: true,
        localCheck: { status: "rejected", reason: "bad signature" },
      })
    ).toBe("termiHub will not install this file.");
  });
});
