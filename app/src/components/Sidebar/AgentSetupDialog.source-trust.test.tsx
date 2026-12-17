/**
 * Each binary source says how far it is trusted before it is picked (#7879):
 * the GitHub download is signed and checked, a branch build is not signed and
 * installs an Unverified agent, and a local file is verified only with a
 * `.sig` file next to it. A dev build names its dev channel instead of calling
 * its download "the released agent".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { forgetAgentSetupChoices } from "./agentSetupChoices";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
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
    devChannel: null,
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

async function renderDialog(
  info: RemoteArchInfo,
  props: Partial<ComponentProps<typeof AgentSetupDialog>> = {}
): Promise<void> {
  detectAgentArch.mockResolvedValue(info);
  await act(async () => {
    root.render(
      withTooltip(<AgentSetupDialog open={true} onOpenChange={vi.fn()} agent={AGENT} {...props} />)
    );
  });
  await flush();
}

const text = (id: string) => byTestId(id)?.textContent ?? null;
const checked = (value: string) =>
  byTestId(`agent-setup-source-${value}`)!.getAttribute("aria-checked") === "true";

const DEV = { branchBuildsAllowed: true, devChannel: "develop" } as const;

describe("AgentSetupDialog — each source says its trust before it is picked (#7879)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    forgetAgentSetupChoices();
    useAgentSetupStatus.setState(useAgentSetupStatus.getInitialState());
    detectAgentArch.mockReset();
    setupRemoteAgent.mockReset();
    setupRemoteAgent.mockResolvedValue({ sessionId: "setup-session" });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("a release build: the download is signed, the local file needs a .sig", async () => {
    await renderDialog(makeArchInfo());

    expect(checked("github")).toBe(true);
    expect(text("agent-setup-source-github-summary")).toContain("released agent");
    expect(text("agent-setup-source-github-trust")).toBe(
      "Signed by termiHub; checked before install"
    );
    // Said before the local file is picked, and before any file is chosen.
    expect(checked("local")).toBe(false);
    expect(text("agent-setup-source-local-trust")).toBe(
      "Verified only if a .sig file sits next to it; otherwise you confirm it"
    );
  });

  it("a dev build names its channel instead of the released agent", async () => {
    await renderDialog(makeArchInfo(DEV));

    expect(text("agent-setup-source-github-summary")).toContain("develop");
    expect(text("agent-setup-source-github-summary")).not.toContain("released");
    expect(text("agent-setup-source-github-trust")).toBe(
      "Dev build (develop): checked against the dev key before install"
    );
  });

  it("a dev build of main names main", async () => {
    await renderDialog(makeArchInfo({ ...DEV, devChannel: "main" }));
    expect(text("agent-setup-source-github-summary")).toContain("main");
    expect(text("agent-setup-source-github-trust")).toContain("Dev build (main)");
  });

  it("a branch build says it is not signed and installs an Unverified agent", async () => {
    await renderDialog(makeArchInfo(DEV));

    expect(checked("branch")).toBe(false);
    expect(text("agent-setup-source-branch-trust")).toBe(
      "Not signed: the agent is marked Unverified"
    );
  });

  it("the trust line is part of each radio's description", async () => {
    await renderDialog(makeArchInfo(DEV));
    for (const value of ["github", "branch", "local"]) {
      const radio = byTestId(`agent-setup-source-${value}`)!;
      const trust = byTestId(`agent-setup-source-${value}-trust`)!;
      expect(radio.getAttribute("aria-describedby")!.split(" ")).toContain(trust.id);
    }
  });
});
