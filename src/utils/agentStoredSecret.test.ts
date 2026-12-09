import { describe, it, expect } from "vitest";
import { agentReadsStoredSecret } from "./agentStoredSecret";

describe("agentReadsStoredSecret (#6963)", () => {
  it.each([
    { authMethod: "password", savePassword: undefined, reads: true },
    { authMethod: "password", savePassword: false, reads: true },
    { authMethod: "password", savePassword: true, reads: true },
    { authMethod: "key", savePassword: undefined, reads: false },
    { authMethod: "key", savePassword: false, reads: false },
    { authMethod: "key", savePassword: true, reads: true },
    { authMethod: "agent", savePassword: true, reads: true },
  ])("$authMethod auth, Save $savePassword → $reads", ({ authMethod, savePassword, reads }) => {
    expect(agentReadsStoredSecret({ authMethod, savePassword })).toBe(reads);
  });
});
