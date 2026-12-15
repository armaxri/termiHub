import { describe, it, expect } from "vitest";
import { agentReconnectingLine } from "./agentReconnectingLine";

describe("agentReconnectingLine (#7125)", () => {
  it("is the plain Reconnecting… without a cause", () => {
    expect(agentReconnectingLine()).toBe("Reconnecting…");
    expect(agentReconnectingLine(null)).toBe("Reconnecting…");
  });

  it("says a timeout as a terminal tab does", () => {
    expect(agentReconnectingLine("[thub-code:timeout] timed out")).toBe(
      "Connection timed out — reconnecting…"
    );
  });

  it("takes a classified failure's shared heading", () => {
    expect(agentReconnectingLine("[thub-code:refused] Connection refused (os error 61)")).toBe(
      "Connection refused — reconnecting…"
    );
  });

  it("names an unclassified cause by its own message", () => {
    expect(agentReconnectingLine("Agent process exited with status 1")).toBe(
      "Agent process exited with status 1 — reconnecting…"
    );
  });
});
