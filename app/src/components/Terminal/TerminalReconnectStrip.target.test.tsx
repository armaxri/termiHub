/**
 * The reconnect strip names what it reconnects to (#9782), worded by the one
 * reconnecting helper every reconnect screen uses: "Reconnecting to db…" in
 * the heading and in the live-region announcement.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { withTooltip } from "@/test/tooltip";
import {
  flushSessionRegion,
  installSessionLifecycleHarness,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";
import type { ProjectedSessionLifecycle } from "@/store/sessionBridge";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { setAgentsViewForTest, EMPTY_AGENTS_VIEW } from "@/store/agentsBridge";
import type { RemoteAgentDefinition } from "@/types/connection";
import { reconnectingHeading } from "@/utils/reconnectStatus";

const TAB = "tab-reconnect-target";

function seedTab(config: TerminalTab["config"], title = "My tab") {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: TAB,
    sessionId: "sess-1",
    title,
    connectionType: config.type,
    contentType: "terminal",
    config,
    panelId: leafId,
    isActive: true,
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

describe("reconnect strip — names its target (#9782)", () => {
  const harness = installSessionLifecycleHarness();
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
  });

  async function renderWith(life: ProjectedSessionLifecycle): Promise<void> {
    harness.transport.setSession(TAB, life);
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} isActive />));
    });
    await flushSessionRegion();
  }

  const heading = () => container.querySelector(".ui-pane-notice__heading")?.textContent;
  const announcement = () =>
    container.querySelector("[data-testid='terminal-reconnect-strip-announcement']")?.textContent;

  it("names an SSH host in the heading and the announcement", async () => {
    seedTab({ type: "ssh", config: { host: "db.example", port: 22 } });
    await renderWith(reconnecting({ phase: "waiting", attempt: 1, delayMs: 4_000 }));
    expect(heading()).toBe(reconnectingHeading("db.example"));
    expect(heading()).toBe("Reconnecting to db.example…");
    expect(announcement()).toBe("Reconnecting to db.example… Attempt 2 of 10.");
  });

  it("names the remote agent a shell on an agent runs on", async () => {
    setAgentsViewForTest({
      ...EMPTY_AGENTS_VIEW,
      remoteAgents: [{ id: "a1", name: "build-box" } as RemoteAgentDefinition],
    });
    seedTab({
      type: "remote-session",
      config: { agentId: "a1", sessionType: "local", shell: "zsh" },
    });
    await renderWith(reconnecting({ phase: "waiting", attempt: 0, delayMs: 4_000 }));
    expect(heading()).toBe("Reconnecting to build-box…");
  });

  it("falls back to the tab title when the config names no target", async () => {
    seedTab({ type: "ssh", config: {} }, "Staging");
    await renderWith(reconnecting({ phase: "waiting", attempt: 0, delayMs: 4_000 }));
    expect(heading()).toBe("Reconnecting to Staging…");
  });

  it("keeps a known cause first (#5831)", async () => {
    seedTab({ type: "ssh", config: { host: "db.example" } });
    await renderWith({
      ...reconnecting({ phase: "waiting", attempt: 0, delayMs: 4_000 }),
      endCause: "remote_closed",
    });
    expect(heading()).toBe("Server closed the connection — reconnecting…");
  });
});
