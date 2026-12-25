/**
 * #8752: a telnet auto-login that was rejected or timed out. The strip above
 * the terminal says which, offers credential re-entry for a rejection and
 * Edit connection on the field to fix, and goes away when dismissed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { TabContent } from "@/types/terminal";
import type { AutoLoginFailure } from "@/types/generated/AutoLoginFailure";
import { checkA11y } from "@/test/axe";
import { recordAutoLoginFailure, resetAutoLoginFailures } from "@/store/autoLoginFailureStore";
import { TooltipProvider } from "@/components/ui";
import {
  AutoLoginFailureStrip,
  autoLoginEditTarget,
  autoLoginFailureCopy,
} from "./AutoLoginFailureStrip";

const REJECTED: AutoLoginFailure = { reason: "rejected", timeoutSecs: 10 };
const NO_PASSWORD_PROMPT: AutoLoginFailure = {
  reason: "noPasswordPrompt",
  timeoutSecs: 10,
  lastOutput: "Passcode:",
};

function seedTab(content: Partial<TabContent> = {}): void {
  useAppStore.setState({
    tabContent: {
      t1: {
        id: "t1",
        sessionId: "s1",
        title: "router",
        connectionType: "telnet",
        contentType: "terminal",
        config: {
          type: "telnet",
          config: { host: "router", port: 23, authMethod: "password", username: "admin" },
        },
        connectionId: "conn-1",
        ...content,
      },
    },
  });
}

describe("autoLoginFailureCopy (#8752)", () => {
  it("maps a rejection to the password field", () => {
    const copy = autoLoginFailureCopy(REJECTED);
    expect(copy.heading).toBe("Auto-login was rejected");
    expect(copy.detail).toContain("asked for the login again");
    expect(copy.lastOutput).toBeNull();
    expect(copy.field).toBe("password");
  });

  it("maps a missing password prompt to its pattern, with the last line", () => {
    const copy = autoLoginFailureCopy(NO_PASSWORD_PROMPT);
    expect(copy.heading).toBe("Auto-login stopped: no password prompt within 10 s");
    expect(copy.lastOutput).toBe("Last line from the device: Passcode:");
    expect(copy.field).toBe("passwordPrompt");
  });

  it("maps a missing login prompt to its pattern", () => {
    const copy = autoLoginFailureCopy({ reason: "noLoginPrompt", timeoutSecs: 5 });
    expect(copy.heading).toBe("Auto-login stopped: no login prompt within 5 s");
    expect(copy.lastOutput).toBeNull();
    expect(copy.field).toBe("loginPrompt");
  });
});

describe("AutoLoginFailureStrip (#8752)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seedTab();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    resetAutoLoginFailures();
    vi.clearAllMocks();
  });

  const strip = () =>
    container.querySelector<HTMLElement>('[data-testid="auto-login-failure-strip"]');
  const byTestId = (id: string) =>
    container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

  function render(): void {
    act(() =>
      root.render(
        <TooltipProvider>
          <AutoLoginFailureStrip tabId="t1" />
        </TooltipProvider>
      )
    );
  }

  function report(failure: AutoLoginFailure, sessionId = "s1"): void {
    act(() => recordAutoLoginFailure({ sessionId, failure }));
  }

  it("renders nothing until the session reports a failure", () => {
    render();
    expect(strip()).toBeNull();
    report(REJECTED, "another-session");
    expect(strip()).toBeNull();
  });

  it("says a rejection and offers credential re-entry and Edit connection", async () => {
    const open = vi.fn();
    useAppStore.setState({ openConnectionEditorTab: open });
    render();
    report(REJECTED);
    const text = strip()?.textContent ?? "";
    expect(text).toContain("Auto-login was rejected");
    expect(strip()?.dataset.variant).toBe("auto-login-failure");
    expect(byTestId("terminal-credential-reentry-open-btn")?.textContent).toBe(
      "Update credentials"
    );
    act(() => byTestId("auto-login-failure-edit-btn")?.click());
    expect(open).toHaveBeenCalledWith(
      "conn-1",
      undefined,
      expect.objectContaining({ field: "password" })
    );
    await checkA11y(container);
  });

  it("opens the shared re-entry form in the strip", () => {
    render();
    report(REJECTED);
    act(() => byTestId("terminal-credential-reentry-open-btn")?.click());
    expect(byTestId("terminal-credential-reentry-open-btn")).toBeNull();
    expect(strip()?.querySelector('input[type="password"]')).not.toBeNull();
  });

  it("says a timeout with the last line and edits the prompt pattern", async () => {
    const open = vi.fn();
    useAppStore.setState({ openConnectionEditorTab: open });
    render();
    report(NO_PASSWORD_PROMPT);
    const text = strip()?.textContent ?? "";
    expect(text).toContain("Auto-login stopped: no password prompt within 10 s");
    expect(text).toContain("Last line from the device: Passcode:");
    // Re-entering the password would not help when the prompt never matched.
    expect(byTestId("terminal-credential-reentry-open-btn")).toBeNull();
    act(() => byTestId("auto-login-failure-edit-btn")?.click());
    expect(open).toHaveBeenCalledWith(
      "conn-1",
      undefined,
      expect.objectContaining({ field: "passwordPrompt" })
    );
    await checkA11y(container);
  });

  it("offers no Edit connection for an unsaved tab", () => {
    seedTab({ connectionId: undefined });
    render();
    report(NO_PASSWORD_PROMPT);
    expect(strip()).not.toBeNull();
    expect(byTestId("auto-login-failure-edit-btn")).toBeNull();
  });

  it("goes away for the session when dismissed", () => {
    render();
    report(REJECTED);
    act(() => byTestId("auto-login-failure-dismiss-btn")?.click());
    expect(strip()).toBeNull();
  });

  it("opens the agent definition on the field for an agent-hosted tab (#8761)", () => {
    const openDefinition = vi.fn();
    const openConnection = vi.fn();
    useAppStore.setState({
      openAgentDefinitionEditorTab: openDefinition,
      openConnectionEditorTab: openConnection,
    });
    seedTab({
      connectionId: undefined,
      config: {
        type: "remote-session",
        config: { agentId: "agent-1", definitionId: "def-7", sessionType: "telnet" },
      },
    });
    render();
    report(NO_PASSWORD_PROMPT);
    act(() => byTestId("auto-login-failure-edit-btn")?.click());
    expect(openDefinition).toHaveBeenCalledWith(
      "agent-1",
      "def-7",
      undefined,
      expect.objectContaining({ field: "passwordPrompt" })
    );
    expect(openConnection).not.toHaveBeenCalled();
  });

  it("offers no Edit connection for an ad-hoc agent session", () => {
    seedTab({
      connectionId: undefined,
      config: { type: "remote-session", config: { agentId: "agent-1", sessionType: "telnet" } },
    });
    render();
    report(REJECTED);
    expect(strip()).not.toBeNull();
    expect(byTestId("auto-login-failure-edit-btn")).toBeNull();
  });

  it("never shows the password", () => {
    seedTab({
      config: {
        type: "telnet",
        config: { host: "router", authMethod: "password", username: "admin", password: "hunter2" },
      },
    });
    render();
    report(REJECTED);
    expect(container.textContent).not.toContain("hunter2");
  });
});

describe("autoLoginEditTarget (#8761)", () => {
  it("edits the saved connection of a direct tab", () => {
    expect(autoLoginEditTarget({ type: "telnet", config: {} }, "conn-1")).toEqual({
      kind: "connection",
      connectionId: "conn-1",
    });
    expect(autoLoginEditTarget({ type: "telnet", config: {} }, null)).toBeNull();
  });

  it("edits the agent definition of an agent-hosted tab", () => {
    const config = {
      type: "remote-session",
      config: { agentId: "agent-1", definitionId: "def-7" },
    } as const;
    expect(autoLoginEditTarget(config, "ignored")).toEqual({
      kind: "agent-definition",
      agentId: "agent-1",
      definitionId: "def-7",
    });
  });
});
