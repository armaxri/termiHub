/**
 * What a release build may install (#7672). A release build offers no branch
 * build of the agent: those are unsigned, so only a dev build lists them. The
 * local file stays, but it says that termiHub has not verified it and needs an
 * explicit confirmation before Start setup works.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { forgetAgentSetupChoices, rememberAgentSetupChoices } from "./agentSetupChoices";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";

const baseUrl = "https://github.com/armaxri/termiHub/releases/download/v0.1.0/termihub-agent-";

function makeArchInfo(overrides: Partial<RemoteArchInfo> = {}): RemoteArchInfo {
  return {
    arch: "x86_64",
    os: "Linux",
    archSuffix: "linux-x64",
    downloadBaseUrl: baseUrl,
    downloadUrl: `${baseUrl}linux-x64`,
    buildBranch: null,
    branchBuildsAllowed: false,
    ...overrides,
  };
}

const detectAgentArch = vi.fn(async (): Promise<RemoteArchInfo> => makeArchInfo());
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
  toast: { loading: vi.fn(() => "toast-1"), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

let container: HTMLDivElement;
let root: Root;

const AGENT: RemoteAgentDefinition = {
  id: "agent-1",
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

async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const byTestId = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<T>(`[data-testid="${id}"]`);

const submit = () => byTestId<HTMLButtonElement>("agent-setup-submit")!;

async function renderDialog(info: RemoteArchInfo): Promise<void> {
  detectAgentArch.mockResolvedValue(info);
  await act(async () => {
    root.render(withTooltip(<AgentSetupDialog open={true} onOpenChange={vi.fn()} agent={AGENT} />));
  });
  await flush();
}

async function useLocalFile(path: string): Promise<void> {
  await act(async () => byTestId("agent-setup-source-local")!.click());
  const input = byTestId<HTMLInputElement>("agent-setup-binary-path")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, path);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const sourceOrder = () =>
  [...document.querySelectorAll('[data-testid^="agent-setup-source-"][role="radio"]')].map((r) =>
    r.getAttribute("data-testid")
  );

describe("AgentSetupDialog — what a release build may install (#7672)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    forgetAgentSetupChoices();
    detectAgentArch.mockReset();
    setupRemoteAgent.mockReset();
    setupRemoteAgent.mockResolvedValue({ sessionId: "setup-session" });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("a release build offers no branch build", async () => {
    await renderDialog(makeArchInfo({ branchBuildsAllowed: false }));

    expect(byTestId("agent-setup-source-branch")).toBeNull();
    expect(sourceOrder()).toEqual(["agent-setup-source-github", "agent-setup-source-local"]);
    expect(byTestId("agent-setup-source-github")!.getAttribute("aria-checked")).toBe("true");
  });

  it("a release build opens on the download even when the last setup used a branch", async () => {
    rememberAgentSetupChoices(AGENT.id, {
      binarySource: "branch",
      branchName: "feature/x",
      localBinaryPath: "",
      installService: false,
    });
    await renderDialog(makeArchInfo({ branchBuildsAllowed: false }));

    expect(byTestId("agent-setup-source-branch")).toBeNull();
    expect(byTestId("agent-setup-source-github")!.getAttribute("aria-checked")).toBe("true");
    await act(async () => submit().click());
    await flush();
    expect(setupRemoteAgent.mock.calls[0][2]).toMatchObject({
      binarySource: { type: "githubDownload" },
    });
  });

  it("a dev build still offers and preselects the branch build", async () => {
    await renderDialog(
      makeArchInfo({ branchBuildsAllowed: true, buildBranch: "feature/666-my-branch" })
    );

    expect(sourceOrder()).toEqual([
      "agent-setup-source-github",
      "agent-setup-source-branch",
      "agent-setup-source-local",
    ]);
    expect(byTestId("agent-setup-source-branch")!.getAttribute("aria-checked")).toBe("true");
    expect(byTestId<HTMLInputElement>("agent-setup-branch-name")!.value).toBe(
      "feature/666-my-branch"
    );
  });

  for (const branchBuildsAllowed of [false, true]) {
    it(`the local file says it is not verified and needs a confirmation (dev: ${branchBuildsAllowed})`, async () => {
      await renderDialog(makeArchInfo({ branchBuildsAllowed }));
      expect(byTestId("agent-setup-local-unverified")).toBeNull();

      await useLocalFile("/home/me/termihub-agent");
      const warning = byTestId("agent-setup-local-unverified")!;
      expect(warning).not.toBeNull();
      expect(warning.textContent).toContain("not verified by termiHub");
      expect(submit().disabled).toBe(true);

      await act(async () => byTestId("agent-setup-allow-unverified")!.click());
      expect(submit().disabled).toBe(false);

      await act(async () => submit().click());
      await flush();
      expect(setupRemoteAgent.mock.calls[0][2]).toMatchObject({
        binarySource: { type: "localFile", path: "/home/me/termihub-agent" },
      });
    });
  }

  it("the confirmation is asked afresh after switching away from the local file", async () => {
    await renderDialog(makeArchInfo());
    await useLocalFile("/home/me/termihub-agent");
    await act(async () => byTestId("agent-setup-allow-unverified")!.click());
    await act(async () => byTestId("agent-setup-source-github")!.click());
    await act(async () => byTestId("agent-setup-source-local")!.click());

    expect(submit().disabled).toBe(true);
  });
});
