/**
 * A running setup reports through one surface (#6721): the dialog's progress
 * block while it is open, a toast only once it has closed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { forgetBackgroundSetupToast, settleBackgroundSetupToast } from "./agentSetupToast";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";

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

type ProgressCallback = (agentId: string, step: string, message: string) => void;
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
  progress: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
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

/** Render, let detection settle, click Start setup and enter the running phase. */
function render(open: boolean): void {
  root.render(
    withTooltip(<AgentSetupDialog open={open} onOpenChange={onOpenChange} agent={makeAgent()} />)
  );
}

async function startSetup(): Promise<void> {
  await act(async () => render(true));
  await flush();
  const submit = byTestId("agent-setup-submit") as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  await act(async () => {
    submit.click();
  });
  await flush();
  // A live background step streams in.
  act(() => {
    progressCallback?.("agent-1", "upload", "Uploading agent binary...");
  });
}

describe("AgentSetupDialog — one progress surface (#6721)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onOpenChange = vi.fn<(open: boolean) => void>();
    progressCallback = null;
    forgetBackgroundSetupToast("agent-1");
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("raises no toast while the open dialog shows the progress", async () => {
    await startSetup();
    expect(byTestId("agent-setup-progress")).not.toBeNull();
    expect(toastMock.progress).not.toHaveBeenCalled();
  });

  it("says a failure in the open dialog only, not in a toast too", async () => {
    await startSetup();
    act(() => progressCallback?.("agent-1", "error", "Upload failed: boom"));
    expect(byTestId("agent-setup-error")).not.toBeNull();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("hands the report to one toast when the dialog closes mid-run", async () => {
    await startSetup();
    await act(async () => render(false));
    expect(toastMock.progress).toHaveBeenCalledTimes(1);
    // The shared progress toast says the step the dialog showed (#9497).
    expect(toastMock.progress).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "agent-setup-agent-1",
        title: "Setting up the agent on Test Host…",
        description: "Uploading the agent",
        stopLabel: "Cancel",
      })
    );
    // The app-wide listener resolves it in place when the setup ends.
    expect(settleBackgroundSetupToast("agent-1", "done", "ok")).toBe(true);
    expect(toastMock.success).toHaveBeenCalledWith("Agent installed on Test Host", {
      id: "agent-setup-agent-1",
    });
  });

  it("starts no toast when the dialog closes because the setup moved to its tab", async () => {
    await startSetup();
    act(() => progressCallback?.("agent-1", "sent", "Install commands sent"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await act(async () => render(false));
    expect(toastMock.progress).not.toHaveBeenCalled();
  });

  it.each(["installed", "failed", "unknown", "ended"])(
    "steps aside and starts no loading toast once the setup reached '%s' (#8520)",
    async (step) => {
      await startSetup();
      act(() => progressCallback?.("agent-1", step, "outcome"));
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(unlistenProgress).toHaveBeenCalled();
      await act(async () => render(false));
      expect(toastMock.progress).not.toHaveBeenCalled();
      // Nothing was handed to a background toast either.
      expect(settleBackgroundSetupToast("agent-1", "done", "ok")).toBe(false);
    }
  );

  it("starts no toast when the dialog closes before a setup started", async () => {
    await act(async () => render(true));
    await flush();
    await act(async () => render(false));
    expect(toastMock.progress).not.toHaveBeenCalled();
  });
});
