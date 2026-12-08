/**
 * #6966: an SSH session with agent forwarding on, on a computer with no SSH
 * agent running, used to skip forwarding silently. The strip above the
 * terminal says so once per session, offers "Set up SSH agent", and goes away
 * for the session when dismissed. The user's real agent is never consulted:
 * the backend answer is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { TabContent } from "@/types/terminal";
import type { SshAgentForwarding } from "@/types/generated/SshAgentForwarding";
import { checkA11y } from "@/test/axe";
import { resetSshAgentForwarding } from "@/store/sshAgentForwardingStore";
import { TooltipProvider } from "@/components/ui";
import { AgentForwardingStrip } from "./AgentForwardingStrip";

const getOutcome = vi.fn(
  (_sessionId: string): Promise<SshAgentForwarding | null> => Promise.resolve("noLocalAgent")
);
const listShells = vi.fn((): Promise<string[]> => Promise.resolve(["zsh"]));

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  getSshAgentForwarding: (sessionId: string) => getOutcome(sessionId),
  listAvailableShells: () => listShells(),
}));

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  getPlatform: () => "macos",
}));

function seedTab(content: Partial<TabContent>): void {
  useAppStore.setState({
    tabContent: {
      t1: {
        id: "t1",
        sessionId: "s1",
        title: "T",
        connectionType: "ssh",
        contentType: "terminal",
        config: { type: "ssh", config: { host: "h", forwardAgent: true } },
        connectionId: "conn-1",
        ...content,
      },
    },
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("AgentForwardingStrip (#6966)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seedTab({});
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    resetSshAgentForwarding();
    vi.clearAllMocks();
  });

  const strip = () =>
    container.querySelector<HTMLElement>('[data-testid="agent-forwarding-strip"]');
  const byId = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

  async function render(): Promise<void> {
    act(() =>
      root.render(
        <TooltipProvider>
          <AgentForwardingStrip tabId="t1" />
        </TooltipProvider>
      )
    );
    await flush();
  }

  it("says forwarding is on but no SSH agent runs, with Set up SSH agent", async () => {
    await render();
    expect(getOutcome).toHaveBeenCalledWith("s1");
    const text = strip()?.textContent ?? "";
    expect(text).toContain("Agent forwarding is on, but no SSH agent is running");
    expect(text).toContain("Your keys were not forwarded");
    expect(byId("agent-forwarding-setup-btn")?.textContent).toBe("Set up SSH agent");
    expect(strip()?.dataset.variant).toBe("agent-forwarding-no-agent");
    // A live-session strip, not taken for a disconnect notice.
    expect(container.querySelector('[data-testid="terminal-disconnect-overlay"]')).toBeNull();
    await checkA11y(container);
  });

  it.each<SshAgentForwarding | null>(["requested", "requestFailed", null])(
    "renders nothing when the outcome is %s",
    async (outcome) => {
      getOutcome.mockResolvedValueOnce(outcome);
      await render();
      expect(strip()).toBeNull();
    }
  );

  it("never asks for an SSH session with forwarding off", async () => {
    seedTab({ config: { type: "ssh", config: { host: "h" } } });
    await render();
    expect(getOutcome).not.toHaveBeenCalled();
    expect(strip()).toBeNull();
  });

  it("never asks for a session that is not SSH", async () => {
    seedTab({ connectionType: "local", config: { type: "local", config: {} } });
    await render();
    expect(getOutcome).not.toHaveBeenCalled();
  });

  it("asks once per session, however often it remounts", async () => {
    await render();
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(getOutcome).toHaveBeenCalledTimes(1);
    expect(strip()).not.toBeNull();
  });

  it("Set up SSH agent opens the setup shell tab", async () => {
    const addTab = vi.fn(() => "tab-setup");
    useAppStore.setState({ addTab });
    await render();
    act(() => byId("agent-forwarding-setup-btn")!.click());
    await flush();
    expect(addTab).toHaveBeenCalledTimes(1);
    const [title, type, payload] = addTab.mock.calls[0] as unknown as [
      string,
      string,
      { config: { shell: string; initialCommand: string } },
    ];
    expect(title).toBe("Set up SSH agent");
    expect(type).toBe("local");
    expect(payload.config.shell).toBe("zsh");
    expect(payload.config.initialCommand).toBe('eval "$(ssh-agent -s)" && ssh-add');
  });

  it("dismissing hides it for the rest of the session", async () => {
    await render();
    act(() => byId("agent-forwarding-dismiss-btn")!.click());
    await flush();
    expect(strip()).toBeNull();
  });
});
