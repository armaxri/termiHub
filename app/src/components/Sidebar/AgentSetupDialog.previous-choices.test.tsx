/**
 * "Set up again" reopens the setup dialog with the previous choices (#7326):
 * the binary source and the branch or local file a setup was started with are what the dialog shows the next time it opens for that
 * agent, in this session. The target build is detected afresh, and a build
 * for another processor is confirmed afresh.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { forgetAgentSetupChoices } from "./agentSetupChoices";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";

const baseUrl = "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-";
const ARCH: RemoteArchInfo = {
  arch: "x86_64",
  os: "Linux",
  archSuffix: "linux-x64",
  downloadBaseUrl: baseUrl,
  downloadUrl: `${baseUrl}linux-x64`,
  buildBranch: null,
  branchBuildsAllowed: true,
  devChannel: null,
};

const detectAgentArch = vi.fn(async (): Promise<RemoteArchInfo> => ARCH);
const setupRemoteAgent = vi.fn(async (..._args: unknown[]) => ({ sessionId: "setup-session" }));

vi.mock("@/services/api", () => ({
  detectAgentArch: () => detectAgentArch(),
  setupRemoteAgent: (...args: unknown[]) => setupRemoteAgent(...args),
  cancelAgentSetup: vi.fn(),
}));
vi.mock("@/services/events", () => ({
  onAgentSetupProgress: vi.fn(async () => vi.fn()),
}));
vi.mock("@/services/nativeDialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("@/store/appStore", () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({ addTab: vi.fn(), requestPassword: vi.fn() }),
}));
vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast: { progress: vi.fn(() => "toast-1"), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

let container: HTMLDivElement;
let root: Root;

function makeAgent(id = "agent-1"): RemoteAgentDefinition {
  return {
    id,
    name: "Test Host",
    config: {
      host: "host.local",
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

async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const byTestId = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<T>(`[data-testid="${id}"]`);

async function renderDialog(open: boolean, agentId = "agent-1"): Promise<void> {
  await act(async () => {
    root.render(
      withTooltip(
        <AgentSetupDialog open={open} onOpenChange={vi.fn()} agent={makeAgent(agentId)} />
      )
    );
  });
  await flush();
}

function type(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  return act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Start a setup from a local file. */
async function startLocalSetup(path: string): Promise<void> {
  await act(async () => byTestId("agent-setup-source-local")!.click());
  await type(byTestId<HTMLInputElement>("agent-setup-binary-path")!, path);
  await act(async () => byTestId("agent-setup-allow-unverified")!.click());
  await act(async () => byTestId("agent-setup-submit")!.click());
  await flush();
  expect(setupRemoteAgent).toHaveBeenCalledTimes(1);
}

describe("AgentSetupDialog — the previous choices (#7326)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    forgetAgentSetupChoices();
    useAgentSetupStatus.setState({ lastFailureKind: {} });
    setupRemoteAgent.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens with the source and file of the last setup", async () => {
    await renderDialog(true);
    await startLocalSetup("/tmp/termihub-agent");
    await renderDialog(false);
    await renderDialog(true);

    expect(byTestId<HTMLInputElement>("agent-setup-binary-path")?.value).toBe(
      "/tmp/termihub-agent"
    );
    // #7662: there is no service option to restore.
    expect(byTestId("agent-setup-install-service")).toBeNull();
  });

  it("opens with the branch of the last setup", async () => {
    await renderDialog(true);
    await act(async () => byTestId("agent-setup-source-branch")!.click());
    await type(byTestId<HTMLInputElement>("agent-setup-branch-name")!, "feature/x");
    await act(async () => byTestId("agent-setup-submit")!.click());
    await flush();
    expect(setupRemoteAgent).toHaveBeenCalledTimes(1);
    await renderDialog(false);
    await renderDialog(true);

    expect(byTestId<HTMLInputElement>("agent-setup-branch-name")?.value).toBe("feature/x");
  });

  it("keeps each agent's choices to that agent", async () => {
    await renderDialog(true);
    await startLocalSetup("/tmp/termihub-agent");
    await renderDialog(false);
    await renderDialog(true, "agent-2");

    expect(byTestId("agent-setup-binary-path")).toBeNull();
  });

  it("a dialog closed without starting a setup remembers nothing", async () => {
    await renderDialog(true);
    await act(async () => byTestId("agent-setup-source-local")!.click());
    await type(byTestId<HTMLInputElement>("agent-setup-binary-path")!, "/tmp/other");
    await renderDialog(false);
    await renderDialog(true);

    expect(byTestId("agent-setup-binary-path")).toBeNull();
  });

  describe("after a failed download (#7881)", () => {
    /** Start a GitHub download, then let it fail with `kind`. */
    async function failGithubSetup(kind: "notPublished" | "downloadFailed" | "unreachable") {
      await renderDialog(true);
      await act(async () => byTestId("agent-setup-submit")!.click());
      await flush();
      expect(setupRemoteAgent).toHaveBeenCalledTimes(1);
      act(() =>
        useAgentSetupStatus.getState().applyProgress("agent-1", "error", "HTTP 404", null, kind)
      );
      await renderDialog(false);
      await renderDialog(true);
    }

    it.each(["notPublished", "downloadFailed"] as const)(
      "Set up again after a %s failure leads with the local file",
      async (kind) => {
        await failGithubSetup(kind);
        expect(byTestId("agent-setup-binary-path")).not.toBeNull();
        expect(byTestId("agent-setup-last-download-failed")?.textContent).toMatch(
          /last download failed/i
        );
        // The local file is the first source, right under the note.
        const local = byTestId("agent-setup-source-local")!;
        const github = byTestId("agent-setup-source-github")!;
        expect(
          local.compareDocumentPosition(github) & Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy();
      }
    );

    it("another failure reopens on the source of the last run", async () => {
      await failGithubSetup("unreachable");
      expect(byTestId("agent-setup-binary-path")).toBeNull();
      expect(byTestId("agent-setup-last-download-failed")).toBeNull();
    });
  });
});
