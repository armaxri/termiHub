/**
 * Saving a transfer view's remote pairing and a network tool's agent by
 * reference, and bringing them back after a restart (#7071).
 */
import { describe, it, expect } from "vitest";
import type { SavedConnection } from "@/types/connection";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { buildPanelTreeFromWorkspace, captureCurrentLayout } from "./workspaceLayout";
import { buildKindTab, captureKindTab, emptyRestoreOutcome } from "./workspaceTabKinds";

const ssh = {
  id: "ssh-1",
  name: "Prod",
  config: { type: "ssh", config: { host: "prod", username: "me" } },
} as unknown as SavedConnection;
const saved: SavedConnection[] = [ssh];
const agents = [{ id: "agent-7", name: "Lab", connected: false }];
const agentContext = { agents, definitions: {} };

function tab(id: string, rest: Partial<TerminalTab>): TerminalTab {
  return {
    id,
    sessionId: null,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "p",
    isActive: false,
    ...rest,
  };
}

const shell = tab("sh", {
  title: "Prod",
  connectionType: "ssh",
  connectionId: "ssh-1",
  sessionId: "s-1",
  config: ssh.config,
});
const transfer = tab("tv", {
  title: "Transfer: Prod",
  contentType: "transfer-view",
  transferViewMeta: { remoteTabId: "sh", localPath: "/home/me", remotePath: "/srv" },
});
const agentPing = tab("ping", {
  title: "Ping",
  contentType: "network-diagnostic",
  networkDiagnosticMeta: {
    tool: "ping",
    prefillHost: "db1",
    runLocation: { kind: "agent", agentId: "agent-7" },
  },
});

describe("transfer view pairing (#7071)", () => {
  it("saves the paired tab's saved connection and the directories, never the session", () => {
    const def = captureKindTab(transfer, saved, [shell, transfer]);
    expect(def).toEqual({
      kind: "transfer-view",
      title: "Transfer: Prod",
      connectionRef: "ssh-1",
      transferView: { localPath: "/home/me", remotePath: "/srv" },
    });
    expect(JSON.stringify(def)).not.toContain("s-1");
  });

  it("keeps the connection a restored view still waits for", () => {
    const waiting = tab("tv", {
      contentType: "transfer-view",
      transferViewMeta: { remoteTabId: null, remoteConnectionId: "ssh-1" },
    });
    expect(captureKindTab(waiting, saved)?.connectionRef).toBe("ssh-1");
  });

  it("saves an unpaired view, or one paired with an unsaved session, without a connection", () => {
    const unpaired = tab("tv", {
      contentType: "transfer-view",
      transferViewMeta: { remoteTabId: null },
    });
    expect(captureKindTab(unpaired, saved, [shell])?.connectionRef).toBeUndefined();
    const adHoc = tab("adhoc", {
      connectionType: "ssh",
      sessionId: "s-2",
      config: { type: "ssh", config: { host: "other" } },
    });
    const pairedAdHoc = tab("tv", {
      contentType: "transfer-view",
      transferViewMeta: { remoteTabId: "adhoc" },
    });
    expect(captureKindTab(pairedAdHoc, saved, [adHoc])?.connectionRef).toBeUndefined();
  });

  it("restores the view waiting for its connection", () => {
    const built = buildKindTab(
      {
        kind: "transfer-view",
        title: "Transfer: Prod",
        connectionRef: "ssh-1",
        transferView: { remotePath: "/srv" },
      },
      saved
    );
    expect("tab" in built && built.tab.transferViewMeta).toEqual({
      remoteTabId: null,
      remotePath: "/srv",
      remoteConnectionId: "ssh-1",
    });
  });

  it("names the view when its connection was deleted", () => {
    const built = buildKindTab(
      { kind: "transfer-view", title: "Transfer: Old", connectionRef: "gone", transferView: {} },
      saved
    );
    expect("skipped" in built && built.skipped).toEqual({
      title: "Transfer: Old",
      reason: "its connection no longer exists",
    });
  });

  it("restores an old unpaired view exactly as before", () => {
    const built = buildKindTab({ kind: "transfer-view", transferView: { localPath: "/a" } }, saved);
    expect("tab" in built && built.tab.transferViewMeta).toEqual({
      remoteTabId: null,
      localPath: "/a",
    });
  });
});

describe("network tool run location (#7071)", () => {
  it("saves the agent a tab runs on", () => {
    expect(captureKindTab(agentPing, saved)?.networkTool).toEqual({
      tool: "ping",
      prefillHost: "db1",
      runAgentId: "agent-7",
    });
  });

  it("saves no agent for a tab that follows the tool's choice or runs here", () => {
    const plain = tab("p1", {
      contentType: "network-diagnostic",
      networkDiagnosticMeta: { tool: "dns-lookup" },
    });
    expect(captureKindTab(plain, saved)?.networkTool).toEqual({ tool: "dns-lookup" });
    const here = tab("p2", {
      contentType: "network-diagnostic",
      networkDiagnosticMeta: { tool: "dns-lookup", runLocation: { kind: "thisComputer" } },
    });
    expect(captureKindTab(here, saved)?.networkTool).toEqual({ tool: "dns-lookup" });
  });

  it("restores the tab on its agent, even while the agent is disconnected", () => {
    const built = buildKindTab(
      { kind: "network-tool", networkTool: { tool: "ping", runAgentId: "agent-7" } },
      saved,
      agents
    );
    expect("tab" in built && built.tab.networkDiagnosticMeta?.runLocation).toEqual({
      kind: "agent",
      agentId: "agent-7",
    });
  });

  it("names the tab when its agent is gone instead of running it locally", () => {
    const built = buildKindTab(
      { kind: "network-tool", title: "Ping", networkTool: { tool: "ping", runAgentId: "gone" } },
      saved,
      agents
    );
    expect("skipped" in built && built.skipped).toEqual({
      title: "Ping",
      reason: "its agent no longer exists",
    });
  });

  it("restores an old tab without a run location", () => {
    const built = buildKindTab(
      { kind: "network-tool", networkTool: { tool: "dns-lookup" } },
      saved,
      []
    );
    expect("tab" in built && built.tab.networkDiagnosticMeta).toEqual({ tool: "dns-lookup" });
  });
});

describe("capture → build round trip (#7071)", () => {
  it("brings back the pairing and the agent; a gone agent is named", () => {
    const root: LeafPanel = {
      type: "leaf",
      id: "p",
      tabs: [shell, transfer, agentPing],
      activeTabId: "sh",
    };
    const layout = captureCurrentLayout(root, saved);

    const outcome = emptyRestoreOutcome();
    const built = buildPanelTreeFromWorkspace(layout, saved, "zsh", agentContext, outcome);
    const tabs = (built as LeafPanel).tabs;
    expect(tabs.find((t) => t.contentType === "transfer-view")?.transferViewMeta).toEqual({
      remoteTabId: null,
      localPath: "/home/me",
      remotePath: "/srv",
      remoteConnectionId: "ssh-1",
    });
    expect(
      tabs.find((t) => t.contentType === "network-diagnostic")?.networkDiagnosticMeta?.runLocation
    ).toEqual({ kind: "agent", agentId: "agent-7" });
    expect(outcome.skipped).toEqual([]);

    const noAgent = emptyRestoreOutcome();
    const without = buildPanelTreeFromWorkspace(
      layout,
      saved,
      "zsh",
      { agents: [], definitions: {} },
      noAgent
    );
    expect((without as LeafPanel).tabs.some((t) => t.contentType === "network-diagnostic")).toBe(
      false
    );
    expect(noAgent.skipped).toEqual([{ title: "Ping", reason: "its agent no longer exists" }]);
  });
});
