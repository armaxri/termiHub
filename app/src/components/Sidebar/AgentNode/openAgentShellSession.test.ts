/**
 * New shell session follows the agent's Agent settings (#9466): the Default
 * shell and Starting directory used to be saved and then ignored — the
 * session always opened the first listed shell in the shell's own default
 * directory. The agent menu and the command palette both open through
 * `openAgentShellSession`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { DEFAULT_AGENT_SETTINGS, type AgentSettings } from "@/types/connection";
import {
  agentNewSessionDirectory,
  agentNewSessionShell,
  openAgentShellSession,
} from "./openAgentShellSession";

function agent(shells: string[], settings: Partial<AgentSettings> = {}) {
  return {
    id: "a1",
    name: "Lab",
    capabilities: {
      connectionTypes: [],
      maxSessions: 10,
      availableShells: shells,
      availableSerialPorts: [],
      availableDockerImages: [],
      agentVersion: "0.5.0",
    },
    agentSettings: { ...DEFAULT_AGENT_SETTINGS, ...settings },
  };
}

describe("agentNewSessionShell (#9466)", () => {
  it("uses the Default shell when the agent lists it", () => {
    expect(
      agentNewSessionShell(agent(["/bin/bash", "/bin/zsh"], { defaultShell: "/bin/zsh" }))
    ).toBe("/bin/zsh");
  });

  it("falls back to the first listed shell when the default is unset or unlisted", () => {
    expect(agentNewSessionShell(agent(["/bin/bash", "/bin/zsh"]))).toBe("/bin/bash");
    expect(
      agentNewSessionShell(agent(["/bin/bash", "/bin/zsh"], { defaultShell: "/bin/fish" }))
    ).toBe("/bin/bash");
  });

  it("uses a typed Default shell when the agent lists no shells", () => {
    expect(agentNewSessionShell(agent([], { defaultShell: "/bin/ksh" }))).toBe("/bin/ksh");
    expect(agentNewSessionShell(agent([]))).toBeUndefined();
  });
});

describe("agentNewSessionDirectory (#9466)", () => {
  it("returns the Starting directory, or nothing when blank", () => {
    expect(agentNewSessionDirectory(agent([], { startingDirectory: "/srv/app" }))).toBe("/srv/app");
    expect(agentNewSessionDirectory(agent([], { startingDirectory: "  " }))).toBeUndefined();
  });
});

describe("openAgentShellSession (#9466)", () => {
  let addTab: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    addTab = vi.fn(() => "tab-id");
    useAppStore.setState({ addTab } as never);
  });

  it("opens the Default shell in the Starting directory", () => {
    openAgentShellSession(
      agent(["/bin/bash", "/bin/zsh"], { defaultShell: "/bin/zsh", startingDirectory: "/srv/app" })
    );
    expect(addTab).toHaveBeenCalledWith(
      "Lab · Zsh",
      "remote-session",
      expect.objectContaining({
        config: expect.objectContaining({
          agentId: "a1",
          sessionType: "shell",
          shell: "/bin/zsh",
          startingDirectory: "/srv/app",
        }),
      })
    );
  });

  it("sends no starting directory when it is blank", () => {
    openAgentShellSession(agent(["/bin/bash"], { startingDirectory: "" }));
    const config = (addTab.mock.calls[0][2] as { config: Record<string, unknown> }).config;
    expect(config.shell).toBe("/bin/bash");
    expect("startingDirectory" in config).toBe(false);
  });
});
