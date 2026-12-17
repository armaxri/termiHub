/**
 * Opened for an agent too old to connect, the setup dialog keeps the step's
 * words: "Update agent on …", an Update button and the versions it moves
 * between (#7127). Opened to set up a new agent it is unchanged.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog, agentUpdateVersions } from "./AgentSetupDialog";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";

const baseUrl = "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-";

const archInfo: RemoteArchInfo = {
  arch: "x86_64",
  os: "Linux",
  archSuffix: "linux-x64",
  downloadBaseUrl: baseUrl,
  downloadUrl: `${baseUrl}linux-x64`,
  buildBranch: null,
  branchBuildsAllowed: true,
  devChannel: null,
};

vi.mock("@/services/api", () => ({
  detectAgentArch: vi.fn(async () => archInfo),
  setupRemoteAgent: vi.fn(async () => ({ sessionId: "setup-session" })),
  cancelAgentSetup: vi.fn(async () => undefined),
}));

vi.mock("@/services/events", () => ({
  onAgentSetupProgress: vi.fn(async () => vi.fn()),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("@/store/appStore", () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({ addTab: vi.fn(), requestPassword: vi.fn() }),
}));

let container: HTMLDivElement;
let root: Root;

function makeAgent(): RemoteAgentDefinition {
  return {
    id: "agent-1",
    name: "Build Box",
    config: {
      host: "build-box",
      port: 22,
      username: "user",
      authMethod: "key",
      keyPath: "/home/user/.ssh/id_ed25519",
    },
    agentSettings: {
      enableMonitoring: true,
      enableFileBrowser: true,
      enableDocker: false,
      defaultShell: null,
      startingDirectory: "",
      logLevel: "info",
      verboseTracing: false,
      persistentScrollbackBufferSizeMb: 4,
    },
    isExpanded: false,
    connectionState: "disconnected",
  };
}

async function renderDialog(
  props: Partial<React.ComponentProps<typeof AgentSetupDialog>> = {}
): Promise<void> {
  await act(async () => {
    root.render(
      withTooltip(
        <AgentSetupDialog open={true} onOpenChange={vi.fn()} agent={makeAgent()} {...props} />
      )
    );
  });
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

describe("agentUpdateVersions", () => {
  it("names both versions when the installed one is known, else the new one", () => {
    expect(agentUpdateVersions("0.2.1", "0.4.0")).toBe("v0.2.1 → v0.4.0");
    expect(agentUpdateVersions(null, "0.4.0")).toBe("v0.4.0");
    expect(agentUpdateVersions("0.2.1", null)).toBeNull();
  });
});

describe("AgentSetupDialog update mode (#7127)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("says Update agent on …, offers Update and names the versions", async () => {
    await renderDialog({ mode: "update", installedVersion: "0.2.1", availableVersion: "0.4.0" });
    expect(document.body.textContent).toContain("Update agent on Build Box");
    expect(document.body.textContent).not.toContain("Set up agent");
    expect(byTestId("agent-setup-submit")?.textContent).toBe("Update");
    expect(byTestId("agent-setup-update-versions")?.textContent).toContain("v0.2.1 → v0.4.0");
  });

  it("keeps the setup words when opened to set up an agent", async () => {
    await renderDialog();
    expect(document.body.textContent).toContain("Set up agent: Build Box");
    expect(byTestId("agent-setup-submit")?.textContent).toBe("Start setup");
    expect(byTestId("agent-setup-update-versions")).toBeNull();
  });
});
