/**
 * Every setup failure names its fix as a button and draws the failure octagon
 * (#8519): a rejected sign-in offers Edit agent… beside Retry (with the retry
 * glyph), a host that refused the write offers Change install path, and after
 * a failure the primary button says Retry instead of Start setup.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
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
  devChannel: null,
};

const detectAgentArch = vi.fn(async (): Promise<RemoteArchInfo> => archInfo);

vi.mock("@/services/api", () => ({
  detectAgentArch: () => detectAgentArch(),
  setupRemoteAgent: vi.fn(async () => ({ sessionId: "setup-session" })),
  cancelAgentSetup: vi.fn(async () => undefined),
}));

type ProgressCallback = (
  agentId: string,
  step: string,
  message: string,
  sessionId: string | null,
  detail: AgentSetupProgress
) => void;
let progressCallback: ProgressCallback | null = null;

vi.mock("@/services/events", () => ({
  onAgentSetupProgress: vi.fn(async (cb: ProgressCallback) => {
    progressCallback = cb;
    return vi.fn();
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

vi.mock("@/store/appStore", () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({ addTab: vi.fn(), requestPassword: vi.fn() }),
}));

const editConnectionForFailure = vi.hoisted(() => vi.fn());
vi.mock("@/utils/connectFailureActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/connectFailureActions")>()),
  editConnectionForFailure,
}));

vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast: { loading: vi.fn(() => "toast-1"), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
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

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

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

async function startSetup(): Promise<void> {
  await renderDialog();
  await act(async () => byTestId<HTMLButtonElement>("agent-setup-submit")!.click());
  await flush();
}

describe("AgentSetupDialog — failure steps (#8519)", () => {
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

  it("offers Edit agent… and a Retry with the retry glyph for a rejected sign-in", async () => {
    detectAgentArch.mockRejectedValueOnce({ code: "auth_failed", message: "Permission denied" });
    await renderDialog();

    const failure = byTestId("agent-setup-detect-error")!;
    // The failure octagon, never colour alone.
    expect(failure.querySelector('[data-icon="failure"]')).not.toBeNull();
    const retry = byTestId("agent-setup-detect-error-retry")!;
    expect(retry.textContent).toBe("Retry");
    expect(retry.querySelector("svg.lucide-refresh-cw")).not.toBeNull();
    // Nothing to start yet: no disabled Start setup beside the failure.
    expect(byTestId("agent-setup-submit")).toBeNull();

    const edit = byTestId("agent-setup-detect-error-edit-agent")!;
    expect(edit.textContent).toBe("Edit agent…");
    await act(async () => edit.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(editConnectionForFailure).toHaveBeenCalledWith("agent-1", "auth", "ssh");
  });

  it("retries the detection from the failure's Retry", async () => {
    detectAgentArch.mockRejectedValueOnce({ code: "connection_refused", message: "refused" });
    await renderDialog();

    expect(byTestId("agent-setup-detect-error-edit-agent")).toBeNull();
    await act(async () => byTestId("agent-setup-detect-error-retry")!.click());
    await flush();

    expect(byTestId("agent-setup-detect-error")).toBeNull();
    expect(byTestId("agent-setup-submit")!.textContent).toBe("Start setup");
  });

  it("says Retry, with the retry glyph, on the primary button after a failed setup", async () => {
    await startSetup();
    emit({ step: "error", message: "No space left on device", failureKind: "diskFull" });

    const failure = byTestId("agent-setup-error")!;
    expect(failure.querySelector('[data-icon="failure"]')).not.toBeNull();
    // The primary button is the retry: no second Retry in the failure.
    expect(byTestId("agent-setup-error-retry")).toBeNull();
    const submit = byTestId<HTMLButtonElement>("agent-setup-submit")!;
    expect(submit.textContent).toBe("Retry");
    expect(submit.querySelector("svg.lucide-refresh-cw")).not.toBeNull();
    expect(submit.disabled).toBe(false);
  });

  it("puts the cursor in the install path for a host that refused the write", async () => {
    await startSetup();
    emit({ step: "error", message: "Permission denied", failureKind: "noWriteAccess" });

    const change = byTestId("agent-setup-error-change-path")!;
    expect(change.textContent).toBe("Change install path");
    // The path sits in the folded Details (#9936): the fix opens it first.
    const details = byTestId<HTMLDetailsElement>("agent-setup-details")!;
    expect(details.open).toBe(false);
    await act(async () => change.click());
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(byTestId("agent-setup-remote-path"));
  });

  it("offers Edit agent… for a sign-in rejected while setting up", async () => {
    await startSetup();
    emit({ step: "error", message: "auth failed", failureKind: "signInRejected" });

    await act(async () => byTestId("agent-setup-error-edit-agent")!.click());
    expect(editConnectionForFailure).toHaveBeenCalledWith("agent-1", "auth", "ssh");
  });
});
