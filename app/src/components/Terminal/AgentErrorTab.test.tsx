/**
 * The unavailable agent's placeholder tab (#9386) rests on the shared
 * connect-failure screen: the agent row's words for why, only the actions that
 * can help, and a busy state that always ends with the attempt. Also the
 * structured IPC error of #4104: never "[object Object]".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { EMPTY_AGENTS_VIEW, setAgentsViewForTest, type AgentsView } from "@/store/agentsBridge";
import type { AgentErrorMeta } from "@/types/terminal";
import { AgentErrorTab } from "./AgentErrorTab";

// The credential plumbing has its own tests; here the attempt goes straight
// to the store's connect, as it does for an agent with a key.
// Each attempt's `reenter` is kept, so Sign in again… can be told from Retry.
const attempts = vi.hoisted(() => [] as { reenter?: boolean }[]);
vi.mock("@/utils/connectAgent", () => ({
  connectAgentWithCredentials: async (
    agent: { id: string },
    deps: { connectRemoteAgent: (id: string) => Promise<void>; reenter?: boolean }
  ) => {
    attempts.push({ reenter: deps.reenter });
    await deps.connectRemoteAgent(agent.id);
    return true;
  },
}));

const META: AgentErrorMeta = {
  agentId: "agent-1",
  agentName: "Build box",
  definitionId: "def-1",
  definitionName: "shell",
  error: "Agent “Build box” is not connected.",
};

function agentsView(
  connectionState: string,
  options: { lastError?: string; defs?: string[]; authMethod?: string } = {}
): AgentsView {
  return {
    ...EMPTY_AGENTS_VIEW,
    remoteAgents: [
      {
        id: "agent-1",
        name: "Build box",
        config: {
          host: "agent-down.example.com",
          port: 22,
          username: "u",
          authMethod: options.authMethod ?? "key",
        },
        connectionState,
        lastError: options.lastError ?? null,
      } as never,
    ],
    agentDefinitions: options.defs
      ? { "agent-1": options.defs.map((id) => ({ id, name: id, sessionType: "shell" }) as never) }
      : {},
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  attempts.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setAgentsViewForTest(EMPTY_AGENTS_VIEW);
  useAppStore.setState(useAppStore.getInitialState());
});

async function render(meta: AgentErrorMeta = META): Promise<void> {
  await act(async () => {
    root.render(<AgentErrorTab tabId="tab-1" isVisible meta={meta} />);
  });
}

function byTestId(id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

async function clickRetry(): Promise<void> {
  await act(async () => {
    byTestId("agent-error-reconnect-btn")!.click();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("AgentErrorTab — the shared connect-failure screen (#9386)", () => {
  it("says why in the agent row's words, with the raw error behind Details", async () => {
    setAgentsViewForTest(
      agentsView("disconnected", { lastError: "Host unreachable: agent-down.example.com" })
    );
    await render();
    expect(byTestId("agent-error-screen")).not.toBeNull();
    expect(byTestId("agent-error-cause")?.textContent).toContain("agent-down.example.com");
    // The cause sits in the placeholder's shared details list (#9020).
    expect(byTestId("agent-error-cause")?.closest("dl.ui-details")).not.toBeNull();
    expect(byTestId("agent-error-reconnect-btn")).not.toBeNull();
    expect(byTestId("agent-error-edit-btn")?.textContent).toBe("Edit remote agent");
    expect(byTestId("agent-error-close-btn")).not.toBeNull();
  });

  it("offers no Retry for an agent that is gone", async () => {
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
    await render();
    expect(container.textContent).toContain("Agent not found");
    expect(byTestId("agent-error-reconnect-btn")).toBeNull();
    expect(byTestId("agent-error-edit-btn")).toBeNull();
    expect(byTestId("agent-error-close-btn")).not.toBeNull();
  });

  it("says the connection is not found, without Retry, on a connected agent", async () => {
    setAgentsViewForTest(agentsView("connected", { defs: ["other"] }));
    await render();
    expect(container.textContent).toContain("Connection not found");
    expect(byTestId("agent-error-cause")?.textContent).toBe(
      "Connection “shell” was not found on agent “Build box”."
    );
    expect(byTestId("agent-error-reconnect-btn")).toBeNull();
  });

  it("never stays busy after an attempt that connects without the definition", async () => {
    setAgentsViewForTest(agentsView("disconnected"));
    useAppStore.setState({
      connectRemoteAgent: vi.fn(async () => {
        setAgentsViewForTest(agentsView("connected", { defs: [] }));
      }),
    } as never);
    await render();
    await clickRetry();
    expect(container.textContent).not.toContain("Reconnecting");
    expect(container.querySelector("[data-phase='connecting']")).toBeNull();
    expect(container.textContent).toContain("Connection not found");
    expect(byTestId("agent-error-reconnect-btn")).toBeNull();
  });

  it("shows the connecting screen while its agent connects from elsewhere", async () => {
    setAgentsViewForTest(agentsView("connecting"));
    await render();
    expect(container.querySelector("[data-phase='connecting']")).not.toBeNull();
    expect(byTestId("agent-error-reconnect-btn")).toBeNull();
  });

  it("renders a structured IPC error's message, never [object Object] (#4104)", async () => {
    setAgentsViewForTest(agentsView("disconnected"));
    useAppStore.setState({
      connectRemoteAgent: vi.fn(() =>
        Promise.reject({ code: "agent_unreachable", message: "agent host refused the connection" })
      ),
    } as never);
    await render();
    await clickRetry();
    expect(container.textContent).toContain("agent host refused the connection");
    expect(container.textContent).not.toContain("[object Object]");
    // The attempt settled: Retry is back.
    expect(byTestId("agent-error-reconnect-btn")).not.toBeNull();
  });
});

// #10131: a rejected password is typed again from the tab, first.
describe("AgentErrorTab — a rejected sign-in (#10131)", () => {
  it("leads with Sign in again…, which asks again, with Retry secondary", async () => {
    setAgentsViewForTest(
      agentsView("disconnected", {
        lastError: "[thub-code:auth_failed] Authentication failed",
        authMethod: "password",
      })
    );
    useAppStore.setState({ connectRemoteAgent: vi.fn(() => Promise.resolve()) } as never);
    await render();
    expect(byTestId("agent-error-cause")?.textContent).toContain("Sign-in rejected");
    const signIn = byTestId("agent-error-sign-in-again-btn");
    expect(signIn?.textContent).toBe("Sign in again…");
    const actions = [...container.querySelectorAll("[data-testid^='agent-error-']")].map((el) =>
      el.getAttribute("data-testid")
    );
    expect(actions.indexOf("agent-error-sign-in-again-btn")).toBeLessThan(
      actions.indexOf("agent-error-reconnect-btn")
    );
    await act(async () => {
      signIn!.click();
    });
    expect(attempts).toEqual([{ reenter: true }]);
  });

  it("offers no Sign in again… for a key the server refused", async () => {
    setAgentsViewForTest(
      agentsView("disconnected", { lastError: "[thub-code:auth_failed] Authentication failed" })
    );
    await render();
    expect(byTestId("agent-error-cause")?.textContent).toContain("Key not accepted");
    expect(byTestId("agent-error-sign-in-again-btn")).toBeNull();
    await clickRetry();
    expect(attempts).toEqual([{ reenter: undefined }]);
  });
});
