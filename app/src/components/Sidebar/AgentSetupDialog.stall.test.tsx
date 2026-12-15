/**
 * The setup dialog offers a systemd service only for a Linux target, shows the
 * running setup's elapsed time, and says when it has gone quiet (#6692).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentSetupProgress } from "@/types/generated/AgentSetupProgress";

// ── Mocks ────────────────────────────────────────────────────────────────

const baseUrl = "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-";

const archInfo: RemoteArchInfo = {
  arch: "x86_64",
  os: "Linux",
  archSuffix: "linux-x64",
  downloadBaseUrl: baseUrl,
  downloadUrl: `${baseUrl}linux-x64`,
  buildBranch: null,
  branchBuildsAllowed: true,
};

const darwinInfo: RemoteArchInfo = {
  arch: "arm64",
  os: "Darwin",
  archSuffix: "macos-arm64",
  downloadBaseUrl: baseUrl,
  downloadUrl: `${baseUrl}macos-arm64`,
  buildBranch: null,
  branchBuildsAllowed: true,
};

const detectAgentArch = vi.fn(async (): Promise<RemoteArchInfo> => archInfo);
const setupRemoteAgent = vi.fn(
  async (_id: string, _config: unknown, _setup: { installService: boolean }) => ({
    sessionId: "setup-session",
  })
);
const cancelAgentSetup = vi.fn(async (_agentId: string): Promise<void> => undefined);

vi.mock("@/services/api", () => ({
  detectAgentArch: () => detectAgentArch(),
  setupRemoteAgent: (id: string, config: unknown, setup: { installService: boolean }) =>
    setupRemoteAgent(id, config, setup),
  cancelAgentSetup: (agentId: string) => cancelAgentSetup(agentId),
}));

type ProgressCallback = (
  agentId: string,
  step: string,
  message: string,
  sessionId: string | null,
  detail: AgentSetupProgress
) => void;
let progressCallback: ProgressCallback | null = null;
const unlistenProgress = vi.fn();

vi.mock("@/services/events", () => ({
  onAgentSetupProgress: vi.fn(async (cb: ProgressCallback) => {
    progressCallback = cb;
    return unlistenProgress;
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const addTab = vi.fn();
vi.mock("@/store/appStore", () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({ addTab, requestPassword: vi.fn() }),
}));

const toastMock = vi.hoisted(() => ({
  loading: vi.fn(() => "toast-1"),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast: toastMock,
}));

// ── Helpers ──────────────────────────────────────────────────────────────

let container: HTMLDivElement;
let root: Root;
let onOpenChange: ReturnType<typeof vi.fn<(open: boolean) => void>>;

function makeAgent(): RemoteAgentDefinition {
  return {
    id: "agent-1",
    name: "Test Host",
    config: {
      host: "host.local",
      port: 22,
      username: "user",
      // Key auth so detection skips the password prompt.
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

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

/** Pick a build in the target-architecture select. */
async function pickBuild(suffix: string): Promise<void> {
  const trigger = byTestId("agent-setup-arch-select")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const option = document.querySelector<HTMLElement>(`[role="option"][data-value="${suffix}"]`)!;
  await act(async () => {
    option.focus();
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

/** Deliver one progress event for the dialog's agent. */
function emit(event: Partial<AgentSetupProgress> & { step: string; message: string }): void {
  const detail: AgentSetupProgress = { agentId: "agent-1", sessionId: null, ...event };
  act(() => {
    progressCallback?.("agent-1", event.step, event.message, null, detail);
  });
}

async function renderDialog(): Promise<void> {
  await act(async () => {
    root.render(
      withTooltip(<AgentSetupDialog open={true} onOpenChange={onOpenChange} agent={makeAgent()} />)
    );
  });
  await flush();
}

/** Render, let detection settle and click Start setup. */
async function startSetup(): Promise<void> {
  await renderDialog();
  await act(async () => {
    (byTestId("agent-setup-submit") as HTMLButtonElement).click();
  });
  await flush();
}

describe("AgentSetupDialog — target OS options and the setup clock (#6692)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onOpenChange = vi.fn<(open: boolean) => void>();
    progressCallback = null;
    vi.clearAllMocks();
    useAgentSetupStatus.setState({ phases: {}, tabs: {}, installingSince: {}, lastActivityAt: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("offers a systemd service for a Linux host", async () => {
    await renderDialog();
    expect(byTestId("agent-setup-install-service")).not.toBeNull();
  });

  it("offers no systemd service for a macOS host and never sends one", async () => {
    detectAgentArch.mockResolvedValueOnce(darwinInfo);
    await renderDialog();
    expect(container.ownerDocument.body.textContent).not.toContain("systemd");
    expect(byTestId("agent-setup-install-service")).toBeNull();

    await act(async () => {
      (byTestId("agent-setup-submit") as HTMLButtonElement).click();
    });
    await flush();
    expect(setupRemoteAgent).toHaveBeenCalledTimes(1);
    expect(setupRemoteAgent.mock.calls[0][2].installService).toBe(false);
  });

  it("drops a ticked service when the target is switched to macOS", async () => {
    await renderDialog();
    await act(async () => {
      (byTestId("agent-setup-install-service") as HTMLButtonElement).click();
    });
    expect(byTestId("agent-setup-install-service")?.getAttribute("aria-checked")).toBe("true");
    // Switching the build to macOS hides the option and unticks it.
    await pickBuild("macos-x64");
    expect(byTestId("agent-setup-install-service")).toBeNull();
    await pickBuild("linux-x64");
    expect(byTestId("agent-setup-install-service")?.getAttribute("aria-checked")).toBe("false");
  });

  it("shows the elapsed time, then a stall note after a minute without a step", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1_000_000);
    await startSetup();
    emit({ step: "upload", message: "Uploading the agent…", stepIndex: 3, stepTotal: 5 });

    act(() => vi.advanceTimersByTime(12_000));
    const clock = byTestId("agent-setup-elapsed")!;
    expect(clock.textContent).toBe("0:12 elapsed");

    act(() => vi.advanceTimersByTime(60_000));
    const stalled = byTestId("agent-setup-elapsed")!;
    expect(stalled.getAttribute("role")).toBe("status");
    expect(stalled.textContent).toBe(
      "Still working on uploading the agent… No progress for 1:12. Cancel setup stops it."
    );
    // The way out is right there.
    expect(byTestId("agent-setup-cancel-running")).not.toBeNull();

    // A new step brings the clock back.
    emit({ step: "script", message: "Preparing…", stepIndex: 4, stepTotal: 5 });
    act(() => vi.advanceTimersByTime(1_000));
    expect(byTestId("agent-setup-elapsed")!.textContent).toBe("1:13 elapsed");
  });
});
