/**
 * Screen-reader announcement and focus handling of the agent error tab (#4514,
 * follow-up to #4331; on the shared failure screen since #9386): the failure is
 * announced assertively exactly once with its reason, the body is described by
 * the cause line, Retry takes focus only in the visible tab, a failed manual
 * retry is announced, and the tab passes axe.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { checkA11y } from "@/test/axe";
import { AgentErrorTab } from "./AgentErrorTab";
import type { AgentErrorMeta } from "@/types/terminal";
import { EMPTY_AGENTS_VIEW, setAgentsViewForTest, type AgentsView } from "@/store/agentsBridge";

vi.mock("@/utils/connectAgent", () => ({
  connectAgentWithCredentials: async (
    agent: { id: string },
    deps: { connectRemoteAgent: (id: string) => Promise<void> }
  ) => {
    await deps.connectRemoteAgent(agent.id);
    return true;
  },
}));

const META = {
  agentId: "agent-1",
  agentName: "Build box",
  definitionId: "def-1",
  definitionName: "shell",
  error: "connection refused",
} as AgentErrorMeta;

const OFFLINE: AgentsView = {
  ...EMPTY_AGENTS_VIEW,
  remoteAgents: [
    {
      id: "agent-1",
      name: "Build box",
      config: { host: "build.example.com", port: 22, username: "u", authMethod: "key" },
      connectionState: "disconnected",
      lastError: null,
    } as never,
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  setAgentsViewForTest(OFFLINE);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setAgentsViewForTest(EMPTY_AGENTS_VIEW);
  useAppStore.setState(useAppStore.getInitialState());
});

async function render(isVisible: boolean): Promise<void> {
  await act(async () => {
    root.render(<AgentErrorTab tabId="tab-1" isVisible={isVisible} meta={META} />);
  });
}

function announcers(): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("[role='status'], [role='alert'], [aria-live]")
  );
}

function reconnectButton(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>('[data-testid="agent-error-reconnect-btn"]')!;
}

describe("AgentErrorTab announcement (#4514)", () => {
  it("announces the failure assertively with its reason, exactly once", async () => {
    await render(true);
    const regions = announcers();
    expect(regions).toHaveLength(1);
    expect(regions[0].getAttribute("role")).toBe("alert");
    expect(regions[0].textContent).toBe("Agent not connected. Agent “Build box” is not connected.");
  });

  it("is described by its cause line", async () => {
    await render(true);
    const body = container.querySelector(".ui-content-overlay") as HTMLElement;
    const description = (body.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(description).toContain("Agent “Build box” is not connected.");
  });

  it("focuses Retry only when the tab is visible", async () => {
    await render(true);
    expect(document.activeElement).toBe(reconnectButton());
    act(() => root.unmount());
    root = createRoot(container);
    (document.activeElement as HTMLElement | null)?.blur();
    await render(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("announces a failed manual retry", async () => {
    useAppStore.setState({
      connectRemoteAgent: vi.fn(() => Promise.reject(new Error("host unreachable"))),
    } as never);
    await render(true);
    await act(async () => {
      reconnectButton().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const regions = announcers();
    expect(regions).toHaveLength(1);
    expect(regions[0].getAttribute("role")).toBe("alert");
    expect(regions[0].textContent).toBe("Connection failed. host unreachable");
  });

  it("has no axe violations", async () => {
    await render(true);
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
