/**
 * A local agent file with a `.sig` sidecar (#7776): the dialog asks the
 * backend for its verdict. A verified file needs no "not verified"
 * confirmation, a file whose signature fails is refused, and one without a
 * signature keeps the confirmation (#7672).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { forgetAgentSetupChoices } from "./agentSetupChoices";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { LocalAgentBinaryCheck } from "@/types/generated/LocalAgentBinaryCheck";
import { LOCAL_CHECK_DELAY_MS } from "./useLocalAgentBinaryCheck";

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

const checkLocalAgentBinary = vi.fn(
  async (_path: string): Promise<LocalAgentBinaryCheck> => ({ status: "unverified" })
);

vi.mock("@/services/api", () => ({
  detectAgentArch: () => detectAgentArch(),
  checkLocalAgentBinary: (path: string) => checkLocalAgentBinary(path),
  setupRemoteAgent: (...args: unknown[]) => setupRemoteAgent(...args),
  cancelAgentSetup: vi.fn(),
}));
vi.mock("@/services/events", () => ({
  onAgentSetupProgress: vi.fn(async () => vi.fn()),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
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

/** Let the debounced file check run and its result land. */
async function waitForCheck(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LOCAL_CHECK_DELAY_MS);
  });
  await flush();
}

describe("AgentSetupDialog — a local file's signature (#7776)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    forgetAgentSetupChoices();
    detectAgentArch.mockReset();
    setupRemoteAgent.mockReset();
    setupRemoteAgent.mockResolvedValue({ sessionId: "setup-session" });
    checkLocalAgentBinary.mockReset();
    // Only the file check's debounce runs on fake time.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("a file with a valid signature shows as verified and needs no confirmation", async () => {
    checkLocalAgentBinary.mockResolvedValue({ status: "verified" });
    await renderDialog(makeArchInfo());
    await useLocalFile("/home/me/termihub-agent");
    await waitForCheck();

    expect(checkLocalAgentBinary).toHaveBeenCalledWith("/home/me/termihub-agent");
    expect(byTestId("agent-setup-local-verified")).not.toBeNull();
    expect(byTestId("agent-setup-local-unverified")).toBeNull();
    expect(submit().disabled).toBe(false);

    await act(async () => submit().click());
    await flush();
    expect(setupRemoteAgent.mock.calls[0][2]).toMatchObject({
      binarySource: { type: "localFile", path: "/home/me/termihub-agent" },
    });
  });

  it("a file whose signature fails is refused with the reason", async () => {
    checkLocalAgentBinary.mockResolvedValue({
      status: "rejected",
      reason: "The signature next to it does not verify.",
    });
    await renderDialog(makeArchInfo());
    await useLocalFile("/home/me/termihub-agent");
    await waitForCheck();

    const notice = byTestId("agent-setup-local-rejected")!;
    expect(notice.textContent).toContain("does not verify");
    expect(byTestId("agent-setup-allow-unverified")).toBeNull();
    expect(submit().disabled).toBe(true);
  });

  it("a file without a signature still needs the confirmation", async () => {
    checkLocalAgentBinary.mockResolvedValue({ status: "unverified" });
    await renderDialog(makeArchInfo());
    await useLocalFile("/home/me/termihub-agent");
    await waitForCheck();

    expect(byTestId("agent-setup-local-unverified")).not.toBeNull();
    expect(submit().disabled).toBe(true);
    await act(async () => byTestId("agent-setup-allow-unverified")!.click());
    expect(submit().disabled).toBe(false);
  });

  it("a failed check falls back to the unverified confirmation", async () => {
    checkLocalAgentBinary.mockRejectedValue(new Error("ipc down"));
    await renderDialog(makeArchInfo());
    await useLocalFile("/home/me/termihub-agent");
    await waitForCheck();

    expect(byTestId("agent-setup-local-unverified")).not.toBeNull();
    expect(submit().disabled).toBe(true);
  });
});
