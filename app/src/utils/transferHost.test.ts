import { describe, it, expect } from "vitest";
import type { TabContent } from "@/types/terminal";
import { sharedTransferHost, transferDirectionLabel, transferHostLabels } from "./transferHost";

function tab(overrides: Partial<TabContent>): TabContent {
  return {
    id: "tab",
    sessionId: "sess",
    title: "Build Box",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "build.example", username: "deploy" } },
    ...overrides,
  } as TabContent;
}

describe("transferHostLabels (#8806)", () => {
  it("names a session with the file browser's host label", () => {
    const labels = transferHostLabels([
      tab({ id: "a", sessionId: "s1" }),
      tab({
        id: "b",
        sessionId: "s2",
        title: "Agent box",
        connectionType: "remote-session",
        config: { type: "remote-session", config: { agentId: "agent-1" } },
      }),
      tab({
        id: "c",
        sessionId: "s3",
        title: "Files",
        connectionType: "docker",
        config: { type: "docker", config: {} },
      }),
    ]);
    expect(labels.get("s1")).toBe("deploy@build.example (SFTP)");
    expect(labels.get("s2")).toBe("Agent box (agent)");
    expect(labels.get("s3")).toBe("Files");
  });

  it("skips tabs with no session and tabs that do not own one", () => {
    const labels = transferHostLabels([
      tab({ id: "e", sessionId: "s1", contentType: "editor", title: "notes.txt" }),
      tab({ id: "x", sessionId: null }),
      tab({ id: "t", sessionId: "s1", title: "Build Box" }),
    ]);
    expect(labels.get("s1")).toBe("deploy@build.example (SFTP)");
    expect(labels.size).toBe(1);
  });
});

describe("sharedTransferHost (#8806)", () => {
  it("is the host every row shares", () => {
    expect(sharedTransferHost(["Build Box", "Build Box"])).toBe("Build Box");
  });

  it("is null when the hosts differ, one is unknown, or there are none", () => {
    expect(sharedTransferHost(["Build Box", "Web"])).toBeNull();
    expect(sharedTransferHost(["Build Box", null])).toBeNull();
    expect(sharedTransferHost([null])).toBeNull();
    expect(sharedTransferHost([])).toBeNull();
  });
});

describe("transferDirectionLabel (#8806)", () => {
  it("names the host when known", () => {
    expect(transferDirectionLabel(true, "Build Box")).toBe("Upload to Build Box");
    expect(transferDirectionLabel(false, "Build Box")).toBe("Download from Build Box");
    expect(transferDirectionLabel(true, null)).toBe("Upload");
    expect(transferDirectionLabel(false, undefined)).toBe("Download");
  });
});
