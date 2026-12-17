import { describe, expect, it } from "vitest";
import {
  agentDefinitionRenameError,
  connectionRenameError,
  savedConnectionRenameError,
} from "./connectionRename";

describe("connectionRenameError (#7966)", () => {
  it("rejects an empty name", () => {
    expect(connectionRenameError("  ", [], "connection")).toBe("Enter a name.");
  });

  it("matches a peer's name trimmed and case-insensitively, as the editor does", () => {
    expect(connectionRenameError("Web", [" web "], "connection")).toBe(
      "A connection with this name already exists in this folder."
    );
    expect(connectionRenameError("Box", ["BOX"], "agentDefinition")).toBe(
      "A definition with this name already exists on this agent."
    );
    expect(connectionRenameError("Web 2", ["Web"], "connection")).toBeNull();
  });
});

describe("savedConnectionRenameError", () => {
  const connections = [
    { id: "a", name: "web", folderId: null },
    { id: "b", name: "db", folderId: null },
    { id: "c", name: "db", folderId: "work" },
  ];

  it("counts only the connections in the same folder, the item itself left out", () => {
    expect(savedConnectionRenameError(connections, "a", "DB")).not.toBeNull();
    expect(savedConnectionRenameError(connections, "a", "web")).toBeNull();
    expect(savedConnectionRenameError(connections, "c", "web")).toBeNull();
  });
});

describe("agentDefinitionRenameError", () => {
  it("counts every other definition on the agent", () => {
    const definitions = [
      { id: "d1", name: "shell" },
      { id: "d2", name: "uart" },
    ];
    expect(agentDefinitionRenameError(definitions, "d1", "UART")).not.toBeNull();
    expect(agentDefinitionRenameError(definitions, "d1", "shell")).toBeNull();
  });
});
