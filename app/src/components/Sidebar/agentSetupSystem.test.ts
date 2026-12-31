import { describe, expect, it } from "vitest";
import { agentSystemLine, hostSystem } from "./agentSetupSystem";

describe("agent setup system words (#9973)", () => {
  it("names a detected host as OS on processor", () => {
    expect(hostSystem("Linux", "riscv64")).toBe("Linux on riscv64");
  });

  it("reads the same for a known build and an unsupported host", () => {
    expect(agentSystemLine("Linux on ARM (aarch64)")).toBe("For Linux on ARM (aarch64)");
    expect(agentSystemLine(hostSystem("Linux", "riscv64"))).toBe("For Linux on riscv64");
  });
});
