import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { getByRole } from "@/test/accessibleRoles";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";

// ── Mocks ────────────────────────────────────────────────────────────────

const detectAgentArch = vi.fn(async (_config: unknown): Promise<RemoteArchInfo> => makeArchInfo());
const setupRemoteAgent = vi.fn();

vi.mock("@/services/api", () => ({
  detectAgentArch: (config: unknown) => detectAgentArch(config),
  setupRemoteAgent: (...args: unknown[]) => setupRemoteAgent(...args),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("@/store/appStore", () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({ addTab: vi.fn(), requestPassword: vi.fn() }),
}));

// ── Helpers ──────────────────────────────────────────────────────────────

let container: HTMLDivElement;
let root: Root;

const baseUrl = "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-";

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

function makeAgent(): RemoteAgentDefinition {
  return {
    id: "agent-1",
    name: "Test Host",
    config: {
      host: "host.local",
      port: 22,
      username: "user",
      // Use key auth so the dialog skips the password prompt during detection.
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

/** Render the dialog and let the async architecture detection settle. */
async function renderAndDetect(agent: RemoteAgentDefinition) {
  await act(async () => {
    root.render(withTooltip(<AgentSetupDialog open={true} onOpenChange={vi.fn()} agent={agent} />));
  });
  // Flush the detection promise + the state updates it triggers.
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("AgentSetupDialog Windows support", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    detectAgentArch.mockReset();
    setupRemoteAgent.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("offers no service and marks the install path read-only for Windows hosts", async () => {
    detectAgentArch.mockResolvedValue(
      makeArchInfo({ os: "Windows_NT", arch: "AMD64", archSuffix: "windows-x64" })
    );

    await renderAndDetect(makeAgent());

    // No service on any host (#7662).
    expect(document.querySelector('[data-testid="agent-setup-install-service"]')).toBeNull();

    // Install path is fixed/read-only and points at %LOCALAPPDATA%.
    const pathInput = document.querySelector(
      '[data-testid="agent-setup-remote-path"]'
    ) as HTMLInputElement | null;
    expect(pathInput).not.toBeNull();
    expect(pathInput!.readOnly).toBe(true);
    expect(pathInput!.value).toContain("%LOCALAPPDATA%");
    expect(pathInput!.value).toContain("termihub-agent.exe");
  });

  it("shows the published .exe download URL for Windows hosts (#4302)", async () => {
    detectAgentArch.mockResolvedValue(
      makeArchInfo({ os: "Windows_NT", arch: "AMD64", archSuffix: "windows-x64" })
    );

    await renderAndDetect(makeAgent());

    const url = document.querySelector(".agent-setup-dialog__url");
    expect(url?.textContent).toBe(`${baseUrl}windows-x64.exe`);
  });

  it("says what each binary source means, and more in its help (#6036)", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());
    await renderAndDetect(makeAgent());
    const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    expect(q("agent-setup-source-github-summary")?.textContent).toBe(
      "The released agent; the usual choice"
    );
    expect(q("agent-setup-source-branch-summary")?.textContent).toBe("A test build of a branch");
    expect(q("agent-setup-source-local-summary")?.textContent).toBe(
      "An agent file on this computer"
    );
    // The radio is described by its summary and its three lines.
    const local = q("agent-setup-source-local")!;
    const said = (local.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(said).toContain("An agent file on this computer");
    expect(said).toContain("or it will not start.");
    // Only the chosen source says more, in place.
    expect(q("agent-setup-source-local-help")).toBeNull();
    // Said once (#6721): the help leaves out the lead that restates the summary.
    expect(q("agent-setup-source-github-help")?.textContent).toBe(
      "It is built for the system shown above. To pick another build, open Details. " +
        "Pick this unless you were asked to test a build."
    );
    await act(async () => local.click());
    expect(q("agent-setup-source-local-help")?.textContent).toContain(
      "an agent you built yourself."
    );
    expect(q("agent-setup-source-github-help")).toBeNull();
  });

  it("shows the extensionless download URL for POSIX hosts", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());

    await renderAndDetect(makeAgent());

    const url = document.querySelector(".agent-setup-dialog__url");
    expect(url?.textContent).toBe(`${baseUrl}linux-x64`);
  });

  it("offers no service and an editable install path for POSIX hosts", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());

    await renderAndDetect(makeAgent());

    // #7662: the root systemd service option is gone.
    expect(document.querySelector('[data-testid="agent-setup-install-service"]')).toBeNull();

    const pathInput = document.querySelector(
      '[data-testid="agent-setup-remote-path"]'
    ) as HTMLInputElement | null;
    expect(pathInput).not.toBeNull();
    expect(pathInput!.readOnly).toBe(false);
    expect(pathInput!.value).toBe("~/.local/bin/termihub-agent");
  });

  it("prefills the install path with the agent's custom agentPath (#5532)", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());
    const agent = makeAgent();
    agent.config.agentPath = "/opt/termihub/termihub-agent";

    await renderAndDetect(agent);

    const pathInput = document.querySelector(
      '[data-testid="agent-setup-remote-path"]'
    ) as HTMLInputElement;
    expect(pathInput.value).toBe("/opt/termihub/termihub-agent");
  });

  it("ignores a saved Windows agentPath on a POSIX host", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());
    const agent = makeAgent();
    agent.config.agentPath = "C:\\Users\\me\\AppData\\Local\\termiHub\\agent\\termihub-agent.exe";

    await renderAndDetect(agent);

    const pathInput = document.querySelector(
      '[data-testid="agent-setup-remote-path"]'
    ) as HTMLInputElement;
    expect(pathInput.value).toBe("~/.local/bin/termihub-agent");
  });

  it("renders the arch picker via ui/Select with the detected arch pre-selected", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());

    await renderAndDetect(makeAgent());

    const trigger = document.querySelector(
      '[data-testid="agent-setup-arch-select"]'
    ) as HTMLButtonElement | null;
    expect(trigger).not.toBeNull();
    // Shared primitive: a Radix trigger button, not a native <select>.
    expect(trigger!.tagName).toBe("BUTTON");
    expect(trigger!.classList.contains("ui-select__trigger")).toBe(true);
    expect(trigger!.id).toBe("arch-select");
    expect(trigger!.getAttribute("data-value")).toBe("linux-x64");
    expect(trigger!.textContent).toContain("linux-x64 (x86_64)");
    expect(document.querySelector("select")).toBeNull();
  });

  it("switches to the Windows install path when a Windows arch is picked", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());

    await renderAndDetect(makeAgent());

    const trigger = document.querySelector(
      '[data-testid="agent-setup-arch-select"]'
    ) as HTMLButtonElement;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const options = Array.from(document.querySelectorAll('[role="option"]'));
    expect(options.length).toBe(7);
    const windowsOption = options.find(
      (o) => o.getAttribute("data-value") === "windows-x64"
    ) as HTMLElement;
    expect(windowsOption).toBeTruthy();
    await act(async () => {
      windowsOption.focus();
      windowsOption.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(trigger.getAttribute("data-value")).toBe("windows-x64");
    const pathInput = document.querySelector(
      '[data-testid="agent-setup-remote-path"]'
    ) as HTMLInputElement;
    expect(pathInput.readOnly).toBe(true);
    expect(pathInput.value).toContain("termihub-agent.exe");
  });
});

describe("AgentSetupDialog control names (#4351)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    detectAgentArch.mockReset();
    setupRemoteAgent.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("names the install path input by its 'Install path on the host' label", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());
    await renderAndDetect(makeAgent());
    // It sits in the folded Details (#9936): unfold it, as the user would.
    await act(async () =>
      document.querySelector<HTMLElement>('[data-testid="agent-setup-details-summary"]')!.click()
    );
    expect(getByRole("textbox", "Install path on the host")).toBe(
      document.querySelector('[data-testid="agent-setup-remote-path"]')
    );
  });

  it("names the binary source radio group by its visible heading", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());
    await renderAndDetect(makeAgent());
    expect(getByRole("radiogroup", "Where the agent comes from")).not.toBeNull();
  });

  it("leaves no <label> in the dialog that labels nothing", async () => {
    detectAgentArch.mockResolvedValue(makeArchInfo());
    await renderAndDetect(makeAgent());
    const dialog = document.querySelector(".agent-setup-dialog") ?? document.body;
    const orphans = Array.from(dialog.querySelectorAll("label"))
      .filter((label) => label.control === null)
      .map((label) => label.outerHTML);
    expect(orphans).toEqual([]);
  });
});
