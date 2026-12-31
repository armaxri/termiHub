/**
 * A host no agent is built for gets no guessed build (#6659): nothing is
 * preselected, Start setup stays disabled until the user picks a local file
 * or confirms a build for another processor, and a visible warning names the
 * detected architecture. The setup tells the backend what was detected and
 * whether the user confirmed a mismatch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { forgetAgentSetupChoices } from "./agentSetupChoices";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";

// ── Mocks ────────────────────────────────────────────────────────────────

const baseUrl = "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-";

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

const openFileDialog = vi.fn(async (..._args: unknown[]): Promise<string | null> => null);

vi.mock("@/services/nativeDialog", () => ({
  open: (...args: unknown[]) => openFileDialog(...args),
}));

vi.mock("@/store/appStore", () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({ addTab: vi.fn(), requestPassword: vi.fn() }),
}));

vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast: { loading: vi.fn(() => "toast-1"), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

// ── Helpers ──────────────────────────────────────────────────────────────

let container: HTMLDivElement;
let root: Root;

function makeArchInfo(overrides: Partial<RemoteArchInfo> = {}): RemoteArchInfo {
  return {
    arch: "x86_64",
    os: "Linux",
    archSuffix: "linux-x64",
    downloadBaseUrl: baseUrl,
    downloadUrl: `${baseUrl}linux-x64`,
    buildBranch: null,
    branchBuildsAllowed: true,
    devChannel: null,
    ...overrides,
  };
}

const RISCV: Partial<RemoteArchInfo> = { arch: "riscv64", archSuffix: null, downloadUrl: null };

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

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

function submit(): HTMLButtonElement {
  return byTestId<HTMLButtonElement>("agent-setup-submit")!;
}

async function renderDialog(info: RemoteArchInfo): Promise<void> {
  detectAgentArch.mockResolvedValue(info);
  await act(async () => {
    root.render(
      withTooltip(<AgentSetupDialog open={true} onOpenChange={vi.fn()} agent={makeAgent()} />)
    );
  });
  await flush();
}

/** Pick a build in the target-architecture select. */
async function pickBuild(suffix: string): Promise<void> {
  const trigger = byTestId<HTMLButtonElement>("agent-setup-arch-select")!;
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

/** Choose "Use local file" and type a path. */
async function useLocalFile(path: string): Promise<void> {
  await act(async () => byTestId("agent-setup-source-local")!.click());
  const input = byTestId<HTMLInputElement>("agent-setup-binary-path")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, path);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Pick a binary source by its radio. */
async function pickSource(source: "github" | "branch" | "local"): Promise<void> {
  await act(async () => byTestId(`agent-setup-source-${source}`)!.click());
}

/** Confirm installing the unverified local file (#7672). */
async function confirmUnverified(): Promise<void> {
  await act(async () => byTestId("agent-setup-allow-unverified")!.click());
}

async function toggleOverride(): Promise<void> {
  await act(async () => byTestId("agent-setup-allow-mismatch")!.click());
}

async function clickStart(): Promise<void> {
  await act(async () => submit().click());
  await flush();
}

/** The setup config the dialog sent to the backend. */
function sentConfig(): Record<string, unknown> {
  expect(setupRemoteAgent).toHaveBeenCalledTimes(1);
  return setupRemoteAgent.mock.calls[0][2] as Record<string, unknown>;
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("AgentSetupDialog on a host no agent is built for (#6659)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    // Each test opens the dialog as a first setup would (#7326).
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

  it("preselects no build and keeps Start setup disabled", async () => {
    await renderDialog(makeArchInfo(RISCV));

    const trigger = byTestId("agent-setup-arch-select")!;
    expect(trigger.getAttribute("data-value")).toBe("");
    expect(trigger.textContent).toContain("Select a build");
    expect(trigger.textContent).not.toContain("linux-x64");
    // No guessed download URL either.
    expect(document.querySelector(".agent-setup-dialog__url")).toBeNull();
    expect(submit().disabled).toBe(true);
  });

  it("shows a warning that names the detected architecture", async () => {
    await renderDialog(makeArchInfo(RISCV));

    const warning = byTestId("agent-setup-arch-warning")!;
    expect(warning).not.toBeNull();
    expect(warning.textContent).toContain("Unsupported processor");
    // The same system words as the line above it (#9973).
    expect(warning.textContent).toContain("no agent is built for Linux on riscv64");
    expect(warning.textContent).toContain("Use an agent file built for riscv64 (below)");
    expect(warning.textContent).not.toContain("binary");
    // Details names the detected system the same way.
    expect(byTestId("agent-setup-details")!.textContent).toContain("Detected: Linux on riscv64");
    // Nothing to confirm until a build is picked.
    expect(byTestId("agent-setup-allow-mismatch")).toBeNull();
  });

  it("opens on the local file with the path field focused (#6793)", async () => {
    await renderDialog(makeArchInfo(RISCV));

    const local = byTestId("agent-setup-source-local")!;
    expect(local.getAttribute("aria-checked")).toBe("true");
    expect(byTestId("agent-setup-source-github")!.getAttribute("aria-checked")).toBe("false");
    const path = byTestId<HTMLInputElement>("agent-setup-binary-path")!;
    expect(document.activeElement).toBe(path);
    // It leads the list, right under the warning.
    const order = [
      ...document.querySelectorAll('[data-testid^="agent-setup-source-"][role="radio"]'),
    ].map((r) => r.getAttribute("data-testid"));
    expect(order).toEqual([
      "agent-setup-source-local",
      "agent-setup-source-github",
      "agent-setup-source-branch",
    ]);
    // Start setup still waits for a file.
    expect(submit().disabled).toBe(true);
  });

  it("disables the network sources and says why (#6793)", async () => {
    await renderDialog(makeArchInfo(RISCV));

    for (const source of ["github", "branch"] as const) {
      const radio = byTestId<HTMLButtonElement>(`agent-setup-source-${source}`)!;
      expect(radio.disabled).toBe(true);
      const reason = byTestId(`agent-setup-source-${source}-disabled-reason`)!;
      expect(reason.textContent).toBe("No riscv64 build is released.");
      expect(radio.getAttribute("aria-describedby")).toBe(reason.id);
    }

    // A click on a disabled source changes nothing.
    await pickSource("github");
    expect(byTestId("agent-setup-source-local")!.getAttribute("aria-checked")).toBe("true");
  });

  it("re-enables the network sources once a build is picked by hand (#6793)", async () => {
    await renderDialog(makeArchInfo(RISCV));

    await pickBuild("linux-x64");
    const github = byTestId<HTMLButtonElement>("agent-setup-source-github")!;
    expect(github.disabled).toBe(false);
    expect(byTestId<HTMLButtonElement>("agent-setup-source-branch")!.disabled).toBe(false);
    expect(byTestId("agent-setup-source-github-disabled-reason")).toBeNull();
  });

  it("offers one file picker: the local source's Browse, not a second one in the warning (#8519)", async () => {
    await renderDialog(makeArchInfo(RISCV));
    openFileDialog.mockResolvedValueOnce("/home/me/termihub-agent-riscv64");

    const warning = byTestId("agent-setup-arch-warning")!;
    expect(warning.querySelector("button")).toBeNull();
    expect(byTestId("agent-setup-arch-choose-local")).toBeNull();
    const browse = byTestId<HTMLButtonElement>("agent-setup-browse")!;
    await act(async () => browse.click());
    await flush();

    expect(openFileDialog).toHaveBeenCalledTimes(1);
    expect(byTestId<HTMLInputElement>("agent-setup-binary-path")!.value).toBe(
      "/home/me/termihub-agent-riscv64"
    );
    // The local file is not verified: it waits for a confirmation (#7672),
    // and the footer says so beside the disabled button (#8519).
    expect(submit().disabled).toBe(true);
    const reason = byTestId("agent-setup-submit-reason")!;
    expect(reason.textContent).toBe("Confirm the unverified file above.");
    expect(submit().getAttribute("aria-describedby")).toBe(reason.id);
    await confirmUnverified();
    expect(submit().disabled).toBe(false);
    expect(byTestId("agent-setup-submit-reason")).toBeNull();
  });

  it("says why Start setup is off while no file is chosen (#8519)", async () => {
    await renderDialog(makeArchInfo(RISCV));

    expect(submit().disabled).toBe(true);
    expect(byTestId("agent-setup-submit-reason")!.textContent).toBe(
      "Choose the agent file to install."
    );
  });

  it("needs an explicit confirmation before installing a picked build", async () => {
    await renderDialog(makeArchInfo(RISCV));

    await pickBuild("linux-x64");
    await pickSource("github");
    expect(submit().disabled).toBe(true);
    expect(byTestId("agent-setup-arch-warning")!.textContent).toContain("Install linux-x64 anyway");

    await toggleOverride();
    expect(submit().disabled).toBe(false);

    await clickStart();
    expect(sentConfig()).toMatchObject({
      binarySource: { type: "githubDownload" },
      remoteOs: "Linux",
      remoteArch: "x86_64",
      detectedOs: "Linux",
      detectedArch: "riscv64",
      allowArchMismatch: true,
    });
  });

  it("drops the confirmation when another build is picked", async () => {
    await renderDialog(makeArchInfo(RISCV));

    await pickBuild("linux-x64");
    await pickSource("github");
    await toggleOverride();
    expect(submit().disabled).toBe(false);

    await pickBuild("linux-arm64");
    expect(submit().disabled).toBe(true);
  });

  it("starts with a local file and sends the detected platform", async () => {
    await renderDialog(makeArchInfo(RISCV));

    await useLocalFile("/home/me/termihub-agent-riscv64");
    await confirmUnverified();
    expect(submit().disabled).toBe(false);

    await clickStart();
    expect(sentConfig()).toMatchObject({
      binarySource: { type: "localFile", path: "/home/me/termihub-agent-riscv64" },
      remoteOs: "Linux",
      remoteArch: "riscv64",
      detectedOs: "Linux",
      detectedArch: "riscv64",
      allowArchMismatch: false,
    });
  });
});

describe("AgentSetupDialog on a supported host (#6659)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    // Each test opens the dialog as a first setup would (#7326).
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

  it("preselects the host's build with no warning and sends no override", async () => {
    await renderDialog(makeArchInfo({ arch: "aarch64", archSuffix: "linux-arm64" }));

    expect(byTestId("agent-setup-arch-select")!.getAttribute("data-value")).toBe("linux-arm64");
    expect(byTestId("agent-setup-arch-warning")).toBeNull();
    expect(byTestId("agent-setup-source-github")!.getAttribute("aria-checked")).toBe("true");
    expect(byTestId<HTMLButtonElement>("agent-setup-source-github")!.disabled).toBe(false);
    // The usual order: the download first, the local file last.
    const order = [
      ...document.querySelectorAll('[data-testid^="agent-setup-source-"][role="radio"]'),
    ].map((r) => r.getAttribute("data-testid"));
    expect(order[0]).toBe("agent-setup-source-github");
    expect(order[2]).toBe("agent-setup-source-local");
    expect(submit().disabled).toBe(false);

    await clickStart();
    expect(sentConfig()).toMatchObject({
      remoteArch: "aarch64",
      detectedArch: "aarch64",
      allowArchMismatch: false,
    });
  });

  it("asks for a confirmation when a build for another processor is picked", async () => {
    await renderDialog(makeArchInfo({ arch: "aarch64", archSuffix: "linux-arm64" }));

    await pickBuild("linux-armv7");
    const warning = byTestId("agent-setup-arch-warning")!;
    expect(warning.textContent).toContain("linux-armv7 is not the build for this host");
    expect(warning.textContent).not.toContain("Unsupported processor");
    expect(submit().disabled).toBe(true);

    await toggleOverride();
    expect(submit().disabled).toBe(false);
  });
});
