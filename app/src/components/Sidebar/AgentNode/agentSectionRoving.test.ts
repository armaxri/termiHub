import { describe, it, expect, vi } from "vitest";
import { createAgentSectionRoving } from "./agentSectionRoving";

describe("createAgentSectionRoving (#8593)", () => {
  it("puts the one stop on the first agent's header by default", () => {
    const roving = createAgentSectionRoving();
    roving.setAgents(["a", "b"]);
    expect(roving.stopFor("a")).toBe("header");
    expect(roving.stopFor("b")).toBeNull();
  });

  it("moves the stop to the focused agent and part", () => {
    const roving = createAgentSectionRoving();
    roving.setAgents(["a", "b"]);
    roving.setTreeRows("b", true);
    roving.setActive("b", "tree");
    expect(roving.stopFor("a")).toBeNull();
    expect(roving.stopFor("b")).toBe("tree");
  });

  it("hands a tree's stop to its header when the tree has no rows", () => {
    const roving = createAgentSectionRoving();
    roving.setAgents(["a", "b"]);
    roving.setTreeRows("b", true);
    roving.setActive("b", "tree");
    roving.setTreeRows("b", false);
    expect(roving.stopFor("b")).toBe("header");
  });

  it("falls back to the first header when the focused agent goes away", () => {
    const roving = createAgentSectionRoving();
    roving.setAgents(["a", "b"]);
    roving.setActive("b", "header");
    roving.setAgents(["a"]);
    expect(roving.stopFor("a")).toBe("header");
  });

  it("notifies only on a change", () => {
    const roving = createAgentSectionRoving();
    const listener = vi.fn();
    roving.subscribe(listener);
    roving.setAgents(["a"]);
    roving.setAgents(["a"]);
    roving.setActive("a", "header");
    roving.setActive("a", "header");
    roving.setTreeRows("a", false);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
