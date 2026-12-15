import { describe, it, expect } from "vitest";
import { backgroundSessionNames } from "./backgroundSessionNames";

describe("backgroundSessionNames (#7498)", () => {
  const connections = [
    { id: "local-1", name: "Build box" },
    { id: "local-2", name: "Another" },
  ];
  const agentDefinitions = {
    "agent-1": [{ id: "def-a", name: "Persisting Shell" }],
  };

  it("names local and agent-hosted background sessions, sorted", () => {
    expect(
      backgroundSessionNames(["agent-1:def-a", "local-1"], connections, agentDefinitions)
    ).toEqual(["Build box", "Persisting Shell"]);
  });

  it("leaves out a session whose connection is not known (yet)", () => {
    expect(backgroundSessionNames(["gone", "local-2"], connections, agentDefinitions)).toEqual([
      "Another",
    ]);
  });
});
