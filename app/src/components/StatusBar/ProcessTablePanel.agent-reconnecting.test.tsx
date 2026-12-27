/**
 * The process list of a session whose agent is reconnecting (#7346): the
 * agent refuses a kill while its link is down (#7318), so Kill is disabled and
 * the panel says why, in the same words as the agent's other surfaces.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ProcessTablePanel } from "./ProcessTablePanel";
import { TooltipProvider } from "@/components/ui/Tooltip";
import type { ProcessInfo } from "@/types/monitoring";

const killProcess = vi.fn();
vi.mock("@/services/api", () => ({
  listProcesses: () =>
    Promise.resolve({
      processes: [
        {
          pid: 4321,
          name: "firefox",
          user: "alice",
          cpuPercent: 12.5,
          memoryPercent: 3.4,
          memoryKb: null,
        },
      ] satisfies ProcessInfo[],
      rankedBy: "cpu",
      limit: 50,
      queryApplied: true,
      cpuIsAverage: false,
    }),
  killProcess: (...args: unknown[]) => killProcess(...args),
}));
vi.mock("@/utils/platform", () => ({ getPlatform: () => "linux" }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  failure: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));

// The session's agent: reconnecting or not, as the test sets it.
const agent = vi.hoisted(() => ({ reconnecting: false }));
vi.mock("@/utils/agentReconnectingGate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/agentReconnectingGate")>()),
  useSessionAgentReconnecting: () => agent.reconnecting,
}));

const REASON = "The agent is reconnecting. Changes are available again once it is connected.";

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <ProcessTablePanel
          open
          host="build"
          sessionId="sess-1"
          connectionType="remote-session"
          onOpenChange={() => {}}
        />
      </TooltipProvider>
    );
  });
  await flush();
}

describe("ProcessTablePanel — the session's agent is reconnecting (#7346)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    agent.reconnecting = false;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("disables Kill and says why", async () => {
    agent.reconnecting = true;
    await render();

    expect((byTestId("process-kill-4321") as HTMLButtonElement).disabled).toBe(true);
    expect(byTestId("process-table-agent-reconnecting")?.textContent).toBe(REASON);
  });

  it("offers Kill, with no notice, while the agent is connected", async () => {
    await render();

    expect((byTestId("process-kill-4321") as HTMLButtonElement).disabled).toBe(false);
    expect(byTestId("process-table-agent-reconnecting")).toBeNull();
  });

  it("does not send a kill confirmed after the agent's link dropped", async () => {
    await render();
    await act(async () => byTestId("process-kill-4321")?.click());
    await flush();
    expect(byTestId("confirm-kill-process-confirm")).not.toBeNull();

    // The link drops while the confirmation is open.
    agent.reconnecting = true;
    await render();
    await act(async () => byTestId("confirm-kill-process-confirm")?.click());
    await flush();

    expect(killProcess).not.toHaveBeenCalled();
    expect(toastMock.info).toHaveBeenCalledWith(REASON, {
      id: "agent-reconnecting-changes-unavailable",
    });
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
