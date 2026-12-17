/**
 * The setup dialog says which step of how many runs, draws the upload as a
 * determinate bar with readable sizes, and names a failure in plain words with
 * one next step, keeping the raw text behind Details (#6647).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentSetupProgress } from "@/types/generated/AgentSetupProgress";
import { recordToastCalls } from "@/test/inlineStatusProbe";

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
  devChannel: null,
};

const detectAgentArch = vi.fn(async (): Promise<RemoteArchInfo> => archInfo);
const setupRemoteAgent = vi.fn(async () => ({ sessionId: "setup-session" }));
const cancelAgentSetup = vi.fn(async (_agentId: string): Promise<void> => undefined);

vi.mock("@/services/api", () => ({
  detectAgentArch: () => detectAgentArch(),
  setupRemoteAgent: () => setupRemoteAgent(),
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

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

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

/** Make `onOpenChange` really close the dialog, as the agent row does. */
function closeForReal(): void {
  onOpenChange.mockImplementation((open) =>
    root.render(
      withTooltip(<AgentSetupDialog open={open} onOpenChange={onOpenChange} agent={makeAgent()} />)
    )
  );
}

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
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

describe("AgentSetupDialog — step count, upload progress and failure kinds (#6647)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onOpenChange = vi.fn<(open: boolean) => void>();
    progressCallback = null;
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("shows which step of how many is running", async () => {
    await startSetup();
    emit({ step: "connect", message: "Opening the SFTP connection…", stepIndex: 1, stepTotal: 5 });

    const progress = byTestId("agent-setup-progress")!;
    expect(progress.textContent).toContain("Step 1 of 5 · Connecting to the host");
    expect(progress.textContent).toContain("Opening the SFTP connection…");
    expect(progress.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("draws the upload as a determinate bar with readable sizes", async () => {
    await startSetup();
    emit({
      step: "upload",
      message: "Uploading the agent…",
      stepIndex: 3,
      stepTotal: 5,
      bytesSent: 3 * 1024 * 1024,
      bytesTotal: 12 * 1024 * 1024,
    });

    const progress = byTestId("agent-setup-progress")!;
    expect(progress.textContent).toContain("Step 3 of 5 · Uploading the agent");
    const bar = progress.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("25");
    expect(byTestId("agent-setup-upload-bytes")!.textContent).toBe("3.0 MB of 12.0 MB · 25%");
  });

  it("names a failure kind with one next step and the raw text behind Details", async () => {
    await startSetup();
    emit({
      step: "error",
      message: "Upload failed: SSH error: create remote file failed: Permission denied",
      failureKind: "noWriteAccess",
    });

    expect(byTestId("agent-setup-error-title")!.textContent).toBe("No write access on the host");
    expect(byTestId("agent-setup-error-hint")!.textContent).toContain("~/.local/bin");
    const details = byTestId("agent-setup-error-details")!;
    expect(details.textContent).toContain("Permission denied");
    expect(details.closest("details")!.open).toBe(false);
    // The open dialog says it in place: no toast beside it (#6721).
    expect(toastMock.error).not.toHaveBeenCalled();
    // Back on the form, ready to try again.
    expect(byTestId("agent-setup-submit")).not.toBeNull();
  });

  it("classifies a failed detection by its error code", async () => {
    detectAgentArch.mockRejectedValueOnce({ code: "auth_failed", message: "Permission denied" });
    await renderDialog();

    expect(byTestId("agent-setup-detect-error-title")!.textContent).toBe("Sign-in was rejected");
    expect(byTestId("agent-setup-detect-error-details")!.textContent).toBe("Permission denied");
  });

  it("shows the deployed message as a toast after the dialog closed (#6718)", async () => {
    closeForReal();
    const calls = recordToastCalls(toastMock.success);
    await startSetup();

    emit({ step: "done", message: "Agent deployed." });
    await flush();

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(byTestId("agent-setup-progress")).toBeNull();
    expect(calls).toEqual([{ message: "Agent installed on Test Host", inline: false }]);
    // It is the setup's one toast, keyed per agent (#6721).
    expect(toastMock.success).toHaveBeenCalledWith("Agent installed on Test Host", {
      id: "agent-setup-agent-1",
    });
  });
});
