/**
 * The setup strip reads the agent's reachability as its sidebar row does (#7546).
 *
 * Once the agent dropped, the strip kept a green "Agent installed" check next to
 * "Reconnecting" while the sidebar and the status bar said the agent was not
 * reachable. The strip's tone now comes from the same presentation the agent's
 * sidebar row uses (`agentRowPresentation`): green only for an agent that is up
 * or freshly installed and not yet connected, amber while it (re)connects or
 * once its connection failed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AgentSetupTabStrip, agentSetupTabNotice, withSetupOutcome } from "./AgentSetupTabStrip";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { useAgentSetupStatus, type AgentSetupTab } from "@/store/agentSetupStatus";
import { agentRowPresentation } from "@/components/Sidebar/AgentNode/agentRowPresentation";

vi.mock("@/hooks/useConnectAgent", () => ({
  useConnectAgent: () => vi.fn(),
  revealAgentRow: vi.fn(),
}));

vi.mock("@/components/Sidebar/AgentSetupDialog", () => ({
  AgentSetupDialog: () => null,
}));

interface StubAgent {
  id: string;
  name: string;
  connectionState: string;
  lastError?: string;
}

const agents = vi.hoisted(() => ({ remoteAgents: [] as StubAgent[] }));
vi.mock("@/store/useProjectedAgents", () => ({ useProjectedAgents: () => agents }));

const TAB = "tab-setup";

const SETUP_TAB: AgentSetupTab = {
  agentId: "agent-1",
  agentName: "build-box",
  reportsExit: true,
  progress: { kind: "installed" },
  dismissed: false,
};

describe("AgentSetupTabStrip reachability (#7546)", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    useAppStore.setState({ closeTab: vi.fn(), dismissTerminalDisconnect: vi.fn() });
    useAgentSetupStatus.setState({
      phases: { "agent-1": "installed" },
      tabs: { [TAB]: SETUP_TAB },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function renderWith(agent: Partial<StubAgent>) {
    agents.remoteAgents = [
      { id: "agent-1", name: "build-box", connectionState: "disconnected", ...agent },
    ];
    const notice = agentSetupTabNotice(useAgentSetupStatus.getState().tabs[TAB], undefined);
    act(() =>
      root.render(withTooltip(<AgentSetupTabStrip tabId={TAB} notice={notice!} exited={false} />))
    );
    const strip = host.querySelector<HTMLElement>("[data-testid='terminal-disconnect-overlay']")!;
    const slot = strip.querySelector<HTMLElement>(".ui-pane-notice__icon")!;
    const svg = slot.querySelector<SVGElement>("svg")!;
    // The tone sits on the notice's icon slot (#8040), the reachability on the glyph.
    const icon = {
      classList: slot.classList,
      getAttribute: (name: string) => svg.getAttribute(name),
    };
    return { strip, icon };
  }

  const SUCCESS = "ui-pane-notice__icon--success";
  const WARNING = "ui-pane-notice__icon--warning";

  it.each(["reconnecting", "connecting"])(
    "an installed agent that is %s shows no green check, but the amber tone",
    (state) => {
      const { strip, icon } = renderWith({ connectionState: state });
      expect(strip.textContent).toContain("Agent installed");
      expect(icon.classList).not.toContain(SUCCESS);
      expect(icon.classList).toContain(WARNING);
      expect(icon.getAttribute("data-reachability")).toBe("connecting");
    }
  );

  it("an agent whose connection failed reads as the sidebar row does, not green", () => {
    // A connect attempt clears the setup phase, as the row's Connect does (#5906).
    useAgentSetupStatus.setState({ phases: {} });
    const { strip, icon } = renderWith({ connectionState: "disconnected", lastError: "timeout" });
    expect(icon.classList).not.toContain(SUCCESS);
    expect(icon.classList).toContain(WARNING);
    // Amber draws the warning glyph, so it differs from a failed setup by more
    // than colour (#8214).
    expect(icon.getAttribute("class")).toContain("lucide-triangle-alert");
    const row = agentRowPresentation("disconnected", true, false, undefined);
    expect(icon.getAttribute("data-reachability")).toBe(row.tone);
    expect(strip.textContent).toContain(`"build-box": ${row.label}.`);
    expect(strip.textContent).not.toContain("ready to connect");
  });

  it("a connected agent keeps the green check", () => {
    const { icon } = renderWith({ connectionState: "connected" });
    expect(icon.classList).toContain(SUCCESS);
    expect(icon.getAttribute("data-reachability")).toBe("connected");
  });

  it("a freshly installed agent that is not connected yet keeps the green check", () => {
    const { strip, icon } = renderWith({ connectionState: "disconnected" });
    expect(icon.classList).toContain(SUCCESS);
    expect(strip.textContent).toContain('"build-box" is ready to connect.');
  });

  it("the tone follows the agent live: a drop turns the check amber", () => {
    const first = renderWith({ connectionState: "connected" });
    expect(first.icon.classList).toContain(SUCCESS);
    const dropped = renderWith({ connectionState: "reconnecting" });
    expect(dropped.icon.classList).not.toContain(SUCCESS);
    expect(dropped.strip.textContent).toContain('"build-box": Reconnecting.');
  });

  // #7622: the bold heading and the tab mark follow the agent's live state too.
  it.each([
    ["reconnecting", "Agent installed · Reconnecting"],
    ["connecting", "Agent installed · Connecting"],
  ])("the heading of an installed agent that is %s names that state", (state, heading) => {
    const { strip } = renderWith({ connectionState: state });
    expect(strip.textContent).toContain(heading);
  });

  it("the heading of an agent whose connection failed names the row's state", () => {
    useAgentSetupStatus.setState({ phases: {} });
    const { strip } = renderWith({ connectionState: "disconnected", lastError: "timeout" });
    const row = agentRowPresentation("disconnected", true, false, undefined);
    expect(strip.textContent).toContain(`Agent installed · ${row.label}`);
  });

  it("a connected or freshly installed agent keeps the plain heading", () => {
    for (const state of ["connected", "disconnected"]) {
      const { strip } = renderWith({ connectionState: state });
      expect(strip.textContent).toContain("Agent installed");
      expect(strip.textContent).not.toContain("Agent installed ·");
    }
  });
});

describe("withSetupOutcome follows the installed agent's state (#7622)", () => {
  it.each(["connecting", "reconnecting"])("an installed agent that is %s spins", (state) => {
    expect(withSetupOutcome("exited", SETUP_TAB, undefined, state)).toBe("connecting");
  });

  it.each([undefined, "connected", "disconnected"])(
    "an installed agent that is %s keeps the finished check",
    (state) => {
      expect(withSetupOutcome("exited", SETUP_TAB, undefined, state)).toBe("finished");
    }
  );

  it("a failed setup keeps its own mark whatever the agent does", () => {
    const failed: AgentSetupTab = { ...SETUP_TAB, progress: { kind: "failed", message: "x" } };
    expect(withSetupOutcome("exited", failed, undefined, "reconnecting")).toBe("disconnected");
  });
});
