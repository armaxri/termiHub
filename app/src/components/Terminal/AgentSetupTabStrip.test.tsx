/**
 * The agent setup tab says when its setup is over (#5865).
 *
 * After a setup the tab stayed open as a plain shell, with no sign whether
 * the agent was installed. The tab now shows the session-end strip of #5908:
 * installed, failed, cancelled, checking or outcome unknown, each with Close
 * tab. The outcome comes from the progress events and, on POSIX only, the exit
 * code of the shell the script replaced: Windows reports 0 for a failed setup
 * too (#5992). It never comes from the terminal output.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { readFileSync } from "fs";
import { join } from "path";
import {
  AgentSetupTabStrip,
  OUTCOME_STATUS,
  agentSetupTabNotice,
  withSetupOutcome,
} from "./AgentSetupTabStrip";
import { TabStatusMark } from "./TabStatusMark";
import { TOP_NOTICE_INSET_VAR } from "./topNoticeInset";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { useAgentSetupStatus, type AgentSetupTab } from "@/store/agentSetupStatus";
import type { TerminalExitInfo } from "@/types/terminal";

const connectAgent = vi.hoisted(() => vi.fn<(agentId: string) => Promise<boolean>>());
const revealAgentRow = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useConnectAgent", () => ({
  useConnectAgent: () => connectAgent,
  revealAgentRow,
}));

// The setup dialog itself has its own tests; the strip only opens it.
vi.mock("@/components/Sidebar/AgentSetupDialog", () => ({
  AgentSetupDialog: ({ open, agent }: { open: boolean; agent: { id: string } }) =>
    open ? <div data-testid="setup-dialog-stub" data-agent={agent.id} /> : null,
}));

const agents = vi.hoisted(() => ({
  remoteAgents: [] as { id: string; name: string; connectionState: string }[],
}));
vi.mock("@/store/useProjectedAgents", () => ({ useProjectedAgents: () => agents }));

vi.mock("@/utils/panelTree", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/panelTree")>()),
  findLeafByTab: () => ({ id: "panel-1" }),
}));

const TAB = "tab-setup";

function setupTab(overrides: Partial<AgentSetupTab> = {}): AgentSetupTab {
  return {
    agentId: "agent-1",
    agentName: "build-box",
    reportsExit: true,
    progress: { kind: "running" },
    dismissed: false,
    ...overrides,
  };
}

const exit = (code: number | null): TerminalExitInfo => ({
  code,
  reason: code === null ? "dropped" : "clean",
});

describe("withSetupOutcome (#5980, #5992)", () => {
  const windows = (progress: AgentSetupTab["progress"] = { kind: "running" }) =>
    setupTab({ reportsExit: false, progress });
  const ended = ["disconnected", "exited"] as const;

  it.each(ended)("POSIX, %s: exit 0 is finished, any other code failed", (s) => {
    expect(withSetupOutcome(s, setupTab(), exit(0))).toBe("finished");
    // Also after the user closed the strip.
    expect(withSetupOutcome(s, setupTab({ dismissed: true }), exit(0))).toBe("finished");
    expect(withSetupOutcome(s, setupTab(), exit(2))).toBe("failed");
  });

  it.each(ended)("a %s setup that failed is failed, a cancelled one cancelled (#8282)", (s) => {
    for (const reportsExit of [true, false]) {
      const failed = setupTab({ reportsExit, progress: { kind: "failed", message: "no" } });
      const cancelled = setupTab({ reportsExit, progress: { kind: "cancelled" } });
      expect(withSetupOutcome(s, failed, exit(0))).toBe("failed");
      expect(withSetupOutcome(s, cancelled, exit(0))).toBe("cancelled");
    }
  });

  it.each(ended)("Windows, %s: exit 0 alone is being checked, never finished", (s) => {
    expect(withSetupOutcome(s, windows(), exit(0))).toBe("checking");
    expect(withSetupOutcome(s, windows(), exit(null))).toBe("checking");
  });

  it.each(ended)("Windows, %s: the checked outcome decides, whatever the exit code", (s) => {
    for (const code of [0, 5, null]) {
      const unknown = windows({ kind: "unknown", message: "?" });
      expect(withSetupOutcome(s, windows({ kind: "installed" }), exit(code))).toBe("finished");
      expect(withSetupOutcome(s, unknown, exit(code))).toBe("unknown");
      expect(withSetupOutcome(s, windows({ kind: "failed", message: "" }), exit(code))).toBe(
        "failed"
      );
    }
  });

  it("a failed or cancelled setup shows its outcome while its shell is open (#8285)", () => {
    for (const reportsExit of [true, false]) {
      const failed = setupTab({ reportsExit, progress: { kind: "failed", message: "no" } });
      const cancelled = setupTab({ reportsExit, progress: { kind: "cancelled" } });
      for (const status of ["connected", "connecting"] as const) {
        expect(withSetupOutcome(status, failed, undefined)).toBe("failed");
        expect(withSetupOutcome(status, cancelled, undefined)).toBe("cancelled");
        // Also after the user closed the strip.
        expect(withSetupOutcome(status, { ...failed, dismissed: true }, undefined)).toBe("failed");
      }
    }
  });

  it("an installed or unknown outcome waits for the shell to end (#8285)", () => {
    const unknown = setupTab({ reportsExit: false, progress: { kind: "unknown", message: "?" } });
    expect(withSetupOutcome("connected", unknown, undefined)).toBe("connected");
    expect(
      withSetupOutcome("connected", setupTab({ progress: { kind: "installed" } }), undefined)
    ).toBe("connected");
  });

  it("keeps the status of a dropped POSIX link, a live setup and other tabs", () => {
    expect(withSetupOutcome("disconnected", setupTab(), exit(null))).toBe("disconnected");
    expect(withSetupOutcome("connected", setupTab(), undefined)).toBe("connected");
    expect(withSetupOutcome("connected", windows({ kind: "installed" }), undefined)).toBe(
      "connected"
    );
    expect(withSetupOutcome("exited", undefined, exit(0))).toBe("exited");
    expect(withSetupOutcome("disconnected", undefined, exit(0))).toBe("disconnected");
  });
});

describe("agentSetupTabNotice (#5865)", () => {
  it("shows nothing while the setup runs, for other tabs and once dismissed", () => {
    expect(agentSetupTabNotice(undefined, exit(0))).toBeNull();
    expect(agentSetupTabNotice(setupTab(), undefined)).toBeNull();
    expect(agentSetupTabNotice(setupTab({ dismissed: true }), exit(0))).toBeNull();
  });

  it("reads a POSIX run's outcome from the exit code of the shell it ended", () => {
    expect(agentSetupTabNotice(setupTab(), exit(0))).toEqual({ kind: "installed" });
    expect(agentSetupTabNotice(setupTab(), exit(1))).toEqual({
      kind: "failed",
      reason: "The setup script exited with code 1.",
    });
  });

  it("says whether a failed POSIX run left an agent in place (#5999)", () => {
    expect(agentSetupTabNotice(setupTab(), exit(10))).toEqual({
      kind: "failed",
      reason: "The new agent was not installed. The previous agent is still in place and starts.",
    });
    // 11 meant "only the service failed" until the option was removed (#7662).
    expect(agentSetupTabNotice(setupTab(), exit(11))).toEqual({
      kind: "failed",
      reason: "The setup script exited with code 11.",
    });
    // Windows codes mean nothing, these two included.
    expect(agentSetupTabNotice(setupTab({ reportsExit: false }), exit(10))).toEqual({
      kind: "checking",
    });
  });

  it("leaves a dropped link (no exit code) to the plain session-end strip", () => {
    expect(agentSetupTabNotice(setupTab(), exit(null))).toBeNull();
  });

  it("a backend failure or a cancel wins over a later exit", () => {
    const failed = setupTab({ progress: { kind: "failed", message: "SFTP connection failed" } });
    expect(agentSetupTabNotice(failed, undefined)).toEqual({
      kind: "failed",
      reason: "SFTP connection failed",
    });
    // The error script exits 1 after the failure was reported.
    expect(agentSetupTabNotice(failed, exit(0))).toEqual({
      kind: "failed",
      reason: "SFTP connection failed",
    });
    expect(agentSetupTabNotice(setupTab({ progress: { kind: "cancelled" } }), exit(0))).toEqual({
      kind: "cancelled",
    });
  });

  it.each([0, 1, 5, null])("never reads a Windows exit code (%s) as an outcome (#5992)", (code) => {
    const windows = setupTab({ reportsExit: false });
    expect(agentSetupTabNotice(windows, undefined)).toBeNull();
    expect(agentSetupTabNotice(windows, exit(code))).toEqual({ kind: "checking" });
  });

  it.each([
    [{ kind: "installed" }, { kind: "installed" }],
    [
      { kind: "failed", message: "why" },
      { kind: "failed", reason: "why" },
    ],
    [
      { kind: "unknown", message: "why" },
      { kind: "unknown", reason: "why" },
    ],
  ] as const)("a Windows run's checked outcome %o wins over its exit code 0", (progress, want) => {
    expect(agentSetupTabNotice(setupTab({ reportsExit: false, progress }), exit(0))).toEqual(want);
  });
});

describe("AgentSetupTabStrip (#5865)", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const closeTab = vi.fn();
  const dismissTerminalDisconnect = vi.fn();

  beforeEach(() => {
    host = document.createElement("div");
    host.className = "terminal-context-trigger";
    document.body.appendChild(host);
    root = createRoot(host);
    closeTab.mockReset();
    dismissTerminalDisconnect.mockReset();
    connectAgent.mockReset();
    revealAgentRow.mockReset();
    agents.remoteAgents = [{ id: "agent-1", name: "build-box", connectionState: "disconnected" }];
    useAppStore.setState({ closeTab, dismissTerminalDisconnect });
    useAgentSetupStatus.setState({
      phases: { "agent-1": "installed" },
      failures: {},
      tabs: { [TAB]: setupTab() },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function render(exitInfo: TerminalExitInfo | undefined, exited = exitInfo !== undefined) {
    const notice = agentSetupTabNotice(useAgentSetupStatus.getState().tabs[TAB], exitInfo);
    expect(notice).not.toBeNull();
    act(() =>
      root.render(
        withTooltip(<AgentSetupTabStrip tabId={TAB} notice={notice!} exited={exited} isActive />)
      )
    );
    const strip = host.querySelector<HTMLElement>("[data-testid='terminal-disconnect-overlay']");
    expect(strip).not.toBeNull();
    return strip!;
  }

  const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid='${id}']`);

  it("an installed agent reads 'Agent installed' with Connect and Close tab, in a top strip", () => {
    const strip = render(exit(0));
    expect(strip.dataset.variant).toBe("agent-setup-installed");
    expect(strip.classList).toContain("ui-pane-notice");
    expect(strip.classList).toContain("ui-pane-notice--neutral");
    expect(q("agent-setup-tab-strip")?.textContent).toContain("Agent installed");
    // The strip's own Connect is the next step, not a trip to the sidebar (#7249).
    expect(strip.textContent).toContain("“build-box” is ready to connect.");
    expect(strip.textContent).not.toContain("from the sidebar");
    // Nothing dropped: scrollback is a reconnect-strip concern (#7454).
    expect(strip.textContent).not.toContain("Scrollback is kept");
    const connect = q("agent-setup-tab-connect-btn");
    expect(connect?.textContent).toBe("Connect");
    expect(connect?.classList).toContain("ui-btn--primary");
    const close = q("agent-setup-tab-close-btn");
    expect(close?.textContent).toBe("Close tab");
    expect(close?.classList).toContain("ui-btn--secondary");
    expect(q("agent-setup-tab-reason")).toBeNull();
    // The terminal is pushed down below it.
    expect(host.style.getPropertyValue(TOP_NOTICE_INSET_VAR)).toMatch(/^\d+px$/);
  });

  it("Connect starts the agent's connect, then closes the tab and shows the agent (#7249)", async () => {
    connectAgent.mockResolvedValue(true);
    render(exit(0));
    await act(async () => q("agent-setup-tab-connect-btn")!.click());
    expect(connectAgent).toHaveBeenCalledWith("agent-1");
    expect(closeTab).toHaveBeenCalledWith(TAB, "panel-1");
    expect(revealAgentRow).toHaveBeenCalledWith("agent-1");
  });

  it("a connect that failed or was declined keeps the setup tab (#7249)", async () => {
    // useConnectAgent toasts the failure itself and resolves false.
    connectAgent.mockResolvedValue(false);
    render(exit(0));
    await act(async () => q("agent-setup-tab-connect-btn")!.click());
    expect(connectAgent).toHaveBeenCalledWith("agent-1");
    expect(closeTab).not.toHaveBeenCalled();
    expect(revealAgentRow).not.toHaveBeenCalled();
  });

  it.each(["connected", "connecting", "reconnecting"])(
    "an agent already %s offers no Connect, and Close tab stays secondary (#7249, #9057)",
    (state) => {
      agents.remoteAgents = [{ id: "agent-1", name: "build-box", connectionState: state }];
      const strip = render(exit(0));
      expect(q("agent-setup-tab-connect-btn")).toBeNull();
      // Nothing is left to decide, so the strip emphasises no close.
      expect(q("agent-setup-tab-close-btn")?.classList).toContain("ui-btn--secondary");
      expect(strip.querySelector(".ui-btn--primary")).toBeNull();
      // It does not grab focus for a close the user did not ask for.
      expect(document.activeElement).not.toBe(q("agent-setup-tab-close-btn"));
      if (state === "connected") expect(strip.textContent).toContain("“build-box” is connected.");
      expect(strip.textContent).not.toContain("Scrollback is kept");
    }
  );

  it.each([
    ["connecting", "“build-box”: Connecting."],
    ["reconnecting", "“build-box”: Reconnecting."],
  ])("an agent already %s says so, not 'ready to connect' (#7326)", (state, line) => {
    agents.remoteAgents = [{ id: "agent-1", name: "build-box", connectionState: state }];
    const strip = render(exit(0));
    expect(strip.textContent).toContain(line);
    expect(strip.textContent).not.toContain("ready to connect");
    expect(strip.textContent).not.toContain("Scrollback is kept.");
  });

  it("an agent removed meanwhile offers no Connect (#7249)", () => {
    agents.remoteAgents = [];
    render(exit(0));
    expect(q("agent-setup-tab-connect-btn")).toBeNull();
  });

  it("only an installed agent offers Connect (#7249)", () => {
    render(exit(1));
    expect(q("agent-setup-tab-connect-btn")).toBeNull();
  });

  describe("Set up again (#7326)", () => {
    const ended: [string, AgentSetupTab["progress"]][] = [
      ["failed", { kind: "failed", message: "Download failed" }],
      ["cancelled", { kind: "cancelled" }],
      ["unknown", { kind: "unknown", message: "Checking timed out." }],
    ];
    const renderEnded = (progress: AgentSetupTab["progress"]) => {
      useAgentSetupStatus.setState({ phases: {}, tabs: { [TAB]: setupTab({ progress }) } });
      return render(exit(1));
    };

    it.each(ended)("a %s setup offers Set up again first, Close tab second", (_kind, progress) => {
      renderEnded(progress);
      const again = q("agent-setup-tab-again-btn");
      expect(again?.textContent).toBe("Set up again");
      expect(again?.classList).toContain("ui-btn--primary");
      expect(q("agent-setup-tab-close-btn")?.classList).toContain("ui-btn--secondary");
      // The retry is where focus lands once the shell is gone.
      expect(document.activeElement).toBe(again);
    });

    it.each(ended)("on a %s setup it opens the agent's setup dialog", (_kind, progress) => {
      renderEnded(progress);
      expect(document.querySelector("[data-testid='setup-dialog-stub']")).toBeNull();
      act(() => q("agent-setup-tab-again-btn")!.click());
      const dialog = document.querySelector<HTMLElement>("[data-testid='setup-dialog-stub']");
      expect(dialog?.dataset.agent).toBe("agent-1");
      // The output that explains the failure stays: the tab is not closed.
      expect(closeTab).not.toHaveBeenCalled();
    });

    it("is not offered for an installed agent", () => {
      render(exit(0));
      expect(q("agent-setup-tab-again-btn")).toBeNull();
    });

    it("is not offered once the agent was removed: Close tab is the primary", () => {
      agents.remoteAgents = [];
      renderEnded({ kind: "cancelled" });
      expect(q("agent-setup-tab-again-btn")).toBeNull();
      expect(q("agent-setup-tab-close-btn")?.classList).toContain("ui-btn--primary");
    });

    it("is not offered while another setup of the agent runs", () => {
      useAgentSetupStatus.setState({
        phases: { "agent-1": "installing" },
        tabs: { [TAB]: setupTab({ progress: { kind: "cancelled" } }) },
      });
      render(exit(1));
      expect(q("agent-setup-tab-again-btn")).toBeNull();
      expect(q("agent-setup-tab-close-btn")?.classList).toContain("ui-btn--primary");
    });
  });

  describe("the tab mark draws what the notice draws (#8282)", () => {
    const tabBarCss = readFileSync(join(__dirname, "TabBar.css"), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      ""
    );
    /** The colour a status's mark takes from TabBar.css. */
    function markColour(status: string): string | undefined {
      for (const rule of tabBarCss.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const selectors = rule[1].split(",").map((sel) => sel.trim());
        if (!selectors.includes(`.tab__state-dot--${status}`)) continue;
        const colour = rule[2].match(/(?:^|;|\s)color:\s*([^;]+);/)?.[1].trim();
        if (colour) return colour;
      }
      return undefined;
    }
    /** The mark colour each notice icon tone stands for. */
    const TONE_COLOUR: Record<string, string> = {
      error: "var(--state-disconnected)",
      neutral: "var(--text-secondary)",
      success: "var(--color-success)",
    };
    const glyphOf = (el: Element | null | undefined) =>
      Array.from(el?.classList ?? []).find((c) => c.startsWith("lucide-") && c !== "lucide-icon");

    it.each([
      ["installed", { kind: "installed" }, exit(0)],
      ["failed", { kind: "failed", message: "Download failed" }, exit(1)],
      ["cancelled", { kind: "cancelled" }, exit(1)],
      ["unknown", { kind: "unknown", message: "Checking timed out." }, exit(0)],
      ["checking", { kind: "running" }, exit(0)],
    ] as const)("a %s setup's tab mark and notice agree", (kind, progress, exitInfo) => {
      agents.remoteAgents = [{ id: "agent-1", name: "build-box", connectionState: "connected" }];
      const tab = setupTab({ reportsExit: kind !== "checking" && kind !== "unknown", progress });
      useAgentSetupStatus.setState({ phases: {}, tabs: { [TAB]: tab } });
      const strip = render(exitInfo);
      expect(strip.dataset.variant).toBe(`agent-setup-${kind}`);
      const noticeIcon = strip.querySelector(".ui-pane-notice__icon");
      const tone = Array.from(noticeIcon?.classList ?? [])
        .find((c) => c.startsWith("ui-pane-notice__icon--"))
        ?.replace("ui-pane-notice__icon--", "");

      const status = withSetupOutcome("disconnected", tab, exitInfo);
      expect(status).toBe(OUTCOME_STATUS[kind]);
      const markHost = document.createElement("div");
      document.body.appendChild(markHost);
      const markRoot = createRoot(markHost);
      act(() => markRoot.render(<TabStatusMark status={status} label="mark" tooltip={false} />));
      const mark = markHost.querySelector(".tab__state-dot");
      expect(glyphOf(mark?.querySelector("svg"))).toBe(glyphOf(noticeIcon?.querySelector("svg")));
      expect(markColour(status), `${kind}: ${tone}`).toBe(TONE_COLOUR[tone ?? ""]);
      act(() => markRoot.unmount());
      markHost.remove();
    });
  });

  it("only the strip is a toast keep-clear zone", () => {
    const strip = render(exit(0));
    const avoid = host.querySelectorAll("[data-toast-avoid]");
    expect(avoid).toHaveLength(1);
    expect(avoid[0]).toBe(strip);
  });

  it("moves focus to Connect once the shell is gone (#7249)", () => {
    render(exit(0));
    expect(document.activeElement).toBe(q("agent-setup-tab-connect-btn"));
  });

  it("moves focus to Close tab when there is nothing to connect", () => {
    agents.remoteAgents = [];
    render(exit(1));
    expect(document.activeElement).toBe(q("agent-setup-tab-close-btn"));
  });

  it("Close tab closes the setup tab in its panel", () => {
    render(exit(0));
    act(() => q("agent-setup-tab-close-btn")!.click());
    expect(closeTab).toHaveBeenCalledWith(TAB, "panel-1");
  });

  it("a failed script is an error strip with the reason, and its row says it failed (#9168)", () => {
    const strip = render(exit(1));
    expect(strip.dataset.variant).toBe("agent-setup-failed");
    expect(strip.classList).toContain("ui-pane-notice--error");
    expect(strip.textContent).toContain("Agent setup failed");
    expect(q("agent-setup-tab-reason")?.textContent).toBe("The setup script exited with code 1.");
    expect(useAgentSetupStatus.getState().phases).toEqual({ "agent-1": "failed" });
    expect(useAgentSetupStatus.getState().failures).toEqual({
      "agent-1": { message: "The setup script exited with code 1." },
    });
    // A failure draws the failure glyph, never the warning triangle (#8214).
    const glyph = strip.querySelector(".ui-pane-notice__icon svg");
    expect(glyph?.classList).toContain("lucide-octagon-x");
    expect(glyph?.classList).not.toContain("lucide-triangle-alert");
  });

  it.each([
    ["notPublished", "No agent build is published for this version", /local file/i],
    ["downloadFailed", "Could not download the agent", /internet connection/i],
  ] as const)(
    "a %s failure says the dialog's plain title and next step, the raw text behind Details (#7881)",
    (failureKind, title, nextStep) => {
      useAgentSetupStatus.setState({
        tabs: {
          [TAB]: setupTab({
            progress: { kind: "failed", message: "HTTP 404 Not Found for https://x", failureKind },
          }),
        },
      });
      const strip = render(exit(1));
      expect(strip.dataset.variant).toBe("agent-setup-failed");
      expect(strip.textContent).toContain(title);
      expect(strip.textContent).not.toContain("The output below says what went wrong");
      expect(strip.textContent).toMatch(nextStep);
      const details = q("agent-setup-tab-reason-details") as HTMLDetailsElement | null;
      expect(details?.tagName).toBe("DETAILS");
      expect(details?.open).toBe(false);
      expect(details?.textContent).toContain("HTTP 404 Not Found for https://x");
      expect(q("agent-setup-tab-reason")).toBeNull();
    }
  );

  it("a 404 never tells the user to check their internet (#7881)", () => {
    useAgentSetupStatus.setState({
      tabs: {
        [TAB]: setupTab({
          progress: { kind: "failed", message: "HTTP 404", failureKind: "notPublished" },
        }),
      },
    });
    const strip = render(undefined, false);
    expect(strip.textContent).not.toMatch(/internet|connection/i);
  });

  it("a backend failure on a live shell keeps the terminal's focus", () => {
    useAgentSetupStatus.setState({
      tabs: { [TAB]: setupTab({ progress: { kind: "failed", message: "Download failed" } }) },
    });
    const before = document.activeElement;
    render(undefined, false);
    expect(q("agent-setup-tab-reason")?.textContent).toBe("Download failed");
    expect(document.activeElement).toBe(before);
  });

  it("a Windows setup whose shell ended with 0 is checked before it says anything (#5992)", () => {
    const outcome = (step: string, message: string) => {
      useAgentSetupStatus.setState({
        phases: {},
        tabs: { [TAB]: setupTab({ reportsExit: false }) },
      });
      const s = useAgentSetupStatus.getState();
      s.applyProgress("agent-1", "sent", "Install commands sent");
      let strip = render(exit(0));
      expect(strip.dataset.variant).toBe("agent-setup-checking");
      expect(strip.textContent).toContain("Checking the agent");
      expect(strip.textContent).not.toContain("Agent installed");
      act(() => s.applyProgress("agent-1", step, message));
      strip = render(exit(0));
      expect(q("agent-setup-tab-close-btn")).not.toBeNull();
      return strip;
    };

    let strip = outcome("failed", "There is no agent at the install path.");
    expect(strip.dataset.variant).toBe("agent-setup-failed");
    expect(q("agent-setup-tab-reason")?.textContent).toBe("There is no agent at the install path.");
    // Its row says the setup failed (#9168).
    expect(useAgentSetupStatus.getState().phases).toEqual({ "agent-1": "failed" });

    strip = outcome("unknown", "Checking the installed agent timed out.");
    expect(strip.dataset.variant).toBe("agent-setup-unknown");
    expect(strip.classList).toContain("ui-pane-notice--neutral");
    expect(strip.textContent).toContain("Agent setup outcome unknown");
    expect(strip.textContent).toContain("Check the output below");
    expect(q("agent-setup-tab-reason")?.textContent).toContain("timed out");
    expect(useAgentSetupStatus.getState().phases).toEqual({ "agent-1": "unknown" });

    strip = outcome("installed", "Agent installed");
    expect(strip.dataset.variant).toBe("agent-setup-installed");
    expect(useAgentSetupStatus.getState().phases).toEqual({ "agent-1": "installed" });
  });

  it("a cancelled setup says so", () => {
    useAgentSetupStatus.setState({
      tabs: { [TAB]: setupTab({ progress: { kind: "cancelled" } }) },
    });
    expect(render(undefined, false).textContent).toContain("Agent setup cancelled");
  });

  // #9057: the strip is the tab's outcome. Its one close control is the
  // plain-text Close tab; no dismiss "x" sits under the tab's own "x".
  it.each([
    ["installed and ready to connect", "disconnected", exit(0), true],
    ["installed and connected", "connected", exit(0), true],
    ["failed", "disconnected", exit(1), true],
    ["failed on a live shell", "disconnected", undefined, false],
  ] as const)(
    "the %s strip offers exactly one close control, and it is no bare x (#9057)",
    (_label, state, exitInfo, exited) => {
      agents.remoteAgents = [{ id: "agent-1", name: "build-box", connectionState: state }];
      if (!exitInfo) {
        useAgentSetupStatus.setState({
          tabs: { [TAB]: setupTab({ progress: { kind: "failed", message: "Download failed" } }) },
        });
      }
      const strip = render(exitInfo, exited);
      expect(q("terminal-disconnect-dismiss-btn")).toBeNull();
      expect(strip.querySelector(".ui-pane-notice__dismiss")).toBeNull();
      const buttons = Array.from(strip.querySelectorAll("button"));
      const closers = buttons.filter(
        (b) =>
          /close|dismiss/i.test(b.textContent ?? "") ||
          /close|dismiss/i.test(b.getAttribute("aria-label") ?? "")
      );
      expect(closers.map((b) => b.dataset.testid)).toEqual(["agent-setup-tab-close-btn"]);
      // Close tab reads as text, without the tab's "x" glyph.
      const close = q("agent-setup-tab-close-btn")!;
      expect(close.textContent).toBe("Close tab");
      expect(close.querySelector("svg")).toBeNull();
      expect(dismissTerminalDisconnect).not.toHaveBeenCalled();
    }
  );
});
