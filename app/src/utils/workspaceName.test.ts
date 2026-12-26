import { describe, expect, it } from "vitest";

import { findWorkspaceByName, workspaceNameError } from "./workspaceName";

const workspaces = [
  { id: "ws-1", name: "Ops" },
  { id: "ws-2", name: " Production " },
];

describe("workspaceNameError (#8955)", () => {
  it.each(["Production", "production", "  PRODUCTION  "])("refuses the taken name %j", (name) => {
    expect(workspaceNameError(workspaces, "ws-1", name)).toBe(
      `A workspace named “${name.trim()}” already exists.`
    );
  });

  it("allows the workspace's own name and a free one", () => {
    expect(workspaceNameError(workspaces, "ws-1", "ops")).toBeNull();
    expect(workspaceNameError(workspaces, "ws-1", "Staging")).toBeNull();
  });

  it("checks a new workspace against all of them, and leaves an empty name to the caller", () => {
    expect(workspaceNameError(workspaces, null, "OPS")).not.toBeNull();
    expect(workspaceNameError(workspaces, null, "   ")).toBeNull();
  });

  it("finds a workspace by its name the same way", () => {
    expect(findWorkspaceByName(workspaces, "production")?.id).toBe("ws-2");
    expect(findWorkspaceByName(workspaces, "")).toBeUndefined();
  });
});
