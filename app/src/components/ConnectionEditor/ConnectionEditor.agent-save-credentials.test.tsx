/**
 * Unticking a remote agent's "Save credentials" removes its saved password on
 * save (#6977), so the editor unlocks a locked store first and cancels the
 * save when the user declines.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { RemoteAgentDefinition } from "@/types/connection";
import { DEFAULT_AGENT_SETTINGS } from "@/types/connection";
import { builtinSshType } from "@/test/builtinSshType";

const toastInfo = vi.fn();

vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      info: (...args: unknown[]) => toastInfo(...args),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mockedInvoke = vi.mocked(invoke);
const AGENT_ID = "agent-save-creds";

function makeAgent(savePassword: boolean): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Lab Agent",
    config: {
      host: "host.example.com",
      port: 22,
      username: "user",
      authMethod: "password",
      savePassword,
    },
    connectionState: "disconnected",
    isExpanded: false,
    agentSettings: DEFAULT_AGENT_SETTINGS,
  };
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

describe("ConnectionEditor — unticking an agent's Save credentials (#6977)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    useAppStore.setState({
      // The agent signs in with the SSH type's fields (#10055).
      connectionTypes: [builtinSshType()],
      credentialStoreStatus: { mode: "master_password", status: "locked" },
    });
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "check_docker_available") return Promise.resolve(false);
      if (cmd === "check_podman_available") return Promise.resolve(false);
      if (cmd === "resolve_credential") return Promise.resolve(null);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  async function flush() {
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    }
  }

  async function renderAndSave(savePassword: boolean, untick: boolean) {
    seedAgentsRegion({ remoteAgents: [makeAgent(savePassword)] });
    const updateRemoteAgent = vi.fn();
    useAppStore.setState({ updateRemoteAgent });
    act(() => {
      root.render(
        <TooltipProvider>
          <ConnectionEditor
            tabId="tab-agent-save-creds"
            meta={{ connectionId: AGENT_ID, folderId: null }}
            isVisible={true}
          />
        </TooltipProvider>
      );
    });
    await flush();
    if (untick) {
      const toggle = container.querySelector<HTMLElement>('[data-testid="field-savePassword"]');
      expect(toggle).not.toBeNull();
      await act(async () => toggle!.click());
    }
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="connection-editor-save"]')!.click();
    });
    await flush();
    return updateRemoteAgent;
  }

  it("unlocks the store, then saves the agent with Save credentials off", async () => {
    const updateRemoteAgent = await renderAndSave(true, true);

    expect(vi.mocked(ensureCredentialStoreUnlocked)).toHaveBeenCalledWith(
      expect.objectContaining({ fieldSecrets: true })
    );
    expect(updateRemoteAgent).toHaveBeenCalledTimes(1);
    const saved = updateRemoteAgent.mock.calls[0][0] as RemoteAgentDefinition;
    expect(saved.config.savePassword).toBe(false);
  });

  it("cancels the save and says why when the user does not unlock", async () => {
    vi.mocked(ensureCredentialStoreUnlocked).mockResolvedValueOnce(false);

    const updateRemoteAgent = await renderAndSave(true, true);

    expect(updateRemoteAgent).not.toHaveBeenCalled();
    // The reason reads in the footer's refused-save line, not in a toast (#9891).
    expect(toastInfo).not.toHaveBeenCalled();
    const line = container.querySelector('[data-testid="connection-editor-blocked"]');
    expect(line?.textContent).toBe(
      "Not saved — unlock saved passwords to remove the saved password."
    );
  });

  it("needs no unlock when the flag is not being turned off", async () => {
    const updateRemoteAgent = await renderAndSave(true, false);

    expect(vi.mocked(ensureCredentialStoreUnlocked)).not.toHaveBeenCalled();
    expect(updateRemoteAgent).toHaveBeenCalledTimes(1);
  });
});
