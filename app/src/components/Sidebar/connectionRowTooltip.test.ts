import { describe, expect, it } from "vitest";
import { connectionRowTitle, connectionRowTooltip } from "./connectionRowTooltip";
import { recentSessionRowTooltip } from "@/components/RecentSessionsSidebar/RecentSessionItem";
import { connectionFolderPath, connectionPathLabel } from "@/utils/jumpHost";
import type { SessionHistoryEntry } from "@/types/sessionHistory";

describe("connectionRowTooltip (#8229)", () => {
  it("says the type and the address it connects to, as the Recent row names the host", () => {
    const config = { host: "prod", username: "admin", port: 22 };
    const lines = connectionRowTooltip({ type: "ssh", config });
    expect(lines).toEqual(["SSH · admin@prod"]);
    const recent = recentSessionRowTooltip({
      dedupKey: "k",
      title: "admin@prod",
      connectionType: "ssh",
      config: { type: "ssh", config },
      firstUsed: 0,
      lastUsed: 0,
      useCount: 1,
      pinned: false,
      promoted: false,
    } as SessionHistoryEntry);
    // The same type word, and the address the Recent row's name says.
    expect(lines[0]).toBe(`${recent[0]} · admin@prod`);
  });

  it("adds a port that is not SSH's default", () => {
    expect(
      connectionRowTooltip({
        type: "ssh",
        config: { host: "build.example.com", username: "deploy", port: 2222 },
      })
    ).toEqual(["SSH · deploy@build.example.com:2222"]);
  });

  it("names a type the badge does not know by its registry name", () => {
    expect(
      connectionRowTooltip({ type: "plugin:acme:k8s", typeName: "Kubernetes", config: {} })
    ).toEqual(["Kubernetes"]);
  });

  it("leads with the state only when the row shows a mark", () => {
    expect(
      connectionRowTooltip({
        type: "plugin:acme:k8s",
        config: {},
        state: "Unavailable · Plugin 'acme' is not installed",
      })
    ).toEqual(["Unavailable · Plugin 'acme' is not installed"]);
  });

  it("lists the jump hosts, the agent, the folder and what runs on connect, in that order", () => {
    expect(
      connectionRowTooltip({
        type: "ssh",
        config: { host: "db", username: "ops" },
        jumpHosts: [{ host: "bastion" } as never],
        agentName: "Build Box",
        folder: "Work / Infra",
        connectLine: "When it connects: runs “Nightly cleanup”",
      })
    ).toEqual([
      "SSH · ops@db",
      "Connects via bastion",
      "On Build Box",
      "In Work / Infra",
      "When it connects: runs “Nightly cleanup”",
    ]);
  });

  it("never carries the double-click hint", () => {
    const lines = connectionRowTooltip({ type: "local", config: { shell: "zsh" } });
    expect(lines.join("\n")).not.toMatch(/double-click/i);
  });

  it("names an agent's shell type as Local, with the shell it opens (#9895)", () => {
    expect(connectionRowTooltip({ type: "shell", config: { shell: "bash" } })).toEqual([
      "Local · Bash",
    ]);
    expect(connectionRowTooltip({ type: "shell" })).toEqual(["Local"]);
  });

  it("says a background session on its own line, after the type (#9895)", () => {
    expect(
      connectionRowTooltip({
        type: "serial",
        config: { port: "/dev/ttyUSB0" },
        background: true,
        agentName: "Lab Pi",
      })
    ).toEqual(["Serial · /dev/ttyUSB0", "Background session", "On Lab Pi"]);
  });

  it("puts the name first in the row's tooltip text", () => {
    expect(connectionRowTitle("Build Box", ["SSH · ci@build"])).toBe("Build Box\nSSH · ci@build");
  });
});

describe("connectionFolderPath", () => {
  const folders = [
    { id: "w", name: "Work", parentId: null, isExpanded: true },
    { id: "i", name: "Infra", parentId: "w", isExpanded: true },
  ];

  it("walks the parents to the root", () => {
    expect(connectionFolderPath("i", folders)).toBe("Work / Infra");
    expect(connectionFolderPath(null, folders)).toBeNull();
  });

  it("keeps the connection path label", () => {
    const connection = { id: "c", name: "db", folderId: "i", config: {} } as never;
    expect(connectionPathLabel(connection, folders)).toBe("Work / Infra / db");
    expect(
      connectionPathLabel({ ...(connection as object), folderId: null } as never, folders)
    ).toBe("db");
  });
});
