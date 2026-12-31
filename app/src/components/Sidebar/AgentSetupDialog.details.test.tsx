/**
 * #9936: the setup dialog leads in plain words, says the detected system as a
 * fact line and folds the build and the install path into Details, which opens
 * by itself when they matter: a processor no agent is built for, or a local
 * file. Update and replace mode keep their own lead and button.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { forgetAgentSetupChoices } from "./agentSetupChoices";
import { withTooltip } from "@/test/tooltip";
import type { RemoteArchInfo } from "@/services/api";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentSetupDialogMode } from "./AgentSetupDialog";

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

async function renderDialog(
  info: RemoteArchInfo,
  props: {
    mode?: AgentSetupDialogMode;
    installedVersion?: string;
    availableVersion?: string;
  } = {}
): Promise<void> {
  detectAgentArch.mockResolvedValue(info);
  await act(async () => {
    root.render(
      withTooltip(
        <AgentSetupDialog open={true} onOpenChange={vi.fn()} agent={makeAgent()} {...props} />
      )
    );
  });
  await flush();
}

/** The folded Details that holds the build and the install path (#9936). */
function details(): HTMLDetailsElement {
  return byTestId<HTMLDetailsElement>("agent-setup-details")!;
}

function text(id: string): string {
  return byTestId(id)?.textContent ?? "";
}

/** The group's accessible name, read from its aria-labelledby. */
function groupName(role: string): string[] {
  return [...document.querySelectorAll(`[role="${role}"]`)].map((el) => {
    const ids = el.getAttribute("aria-labelledby")?.split(" ") ?? [];
    return ids.map((i) => document.getElementById(i)?.textContent ?? "").join(" ");
  });
}

describe("AgentSetupDialog leads in plain words and folds the details (#9936)", () => {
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

  it("leads with what termiHub does, without build-system words", async () => {
    await renderDialog(makeArchInfo());
    expect(text("agent-setup-description")).toBe(
      "termiHub installs its agent on host.local. You can watch it in an SSH terminal."
    );
    expect(text("agent-setup-description")).not.toMatch(/binary/i);
  });

  it("says the detected system as a fact line", async () => {
    await renderDialog(makeArchInfo({ arch: "aarch64", archSuffix: "linux-arm64" }));
    expect(text("agent-setup-system")).toBe("For Linux on ARM (aarch64)");
  });

  it("folds the build and the install path on a detected, supported host", async () => {
    await renderDialog(makeArchInfo());
    const d = details();
    expect(d.open).toBe(false);
    expect(d.querySelector("summary")!.textContent).toBe("Details");
    expect(d.contains(byTestId("agent-setup-arch-select"))).toBe(true);
    expect(d.contains(byTestId("agent-setup-remote-path"))).toBe(true);
    // The source choice and Start setup stay outside it.
    expect(d.contains(byTestId("agent-setup-source-github"))).toBe(false);
    expect(submit().disabled).toBe(false);
  });

  it("opens Details by itself on a processor no agent is built for", async () => {
    await renderDialog(makeArchInfo(RISCV));
    expect(details().open).toBe(true);
    expect(text("agent-setup-system")).toBe("Detected Linux on riscv64");
  });

  it("opens Details by itself when the user picks a local file", async () => {
    await renderDialog(makeArchInfo());
    expect(details().open).toBe(false);
    await act(async () => byTestId("agent-setup-source-local")!.click());
    expect(details().open).toBe(true);
  });

  it("opens and closes Details on its summary", async () => {
    await renderDialog(makeArchInfo());
    const summary = details().querySelector("summary")!;
    await act(async () => summary.click());
    await flush(2);
    expect(details().open).toBe(true);
    await act(async () => summary.click());
    await flush(2);
    expect(details().open).toBe(false);
  });

  it("names the source group in plain words", async () => {
    await renderDialog(makeArchInfo());
    expect(groupName("radiogroup")).toContain("Where the agent comes from");
    expect(document.body.textContent).not.toContain("Binary source");
    expect(document.body.textContent).not.toContain("Target architecture");
  });

  it("keeps update mode: the versions, its own lead and Update, the setup folded (#9962)", async () => {
    await renderDialog(makeArchInfo(), {
      mode: "update",
      installedVersion: "0.2.1",
      availableVersion: "0.4.0",
    });
    expect(text("agent-setup-update-versions")).toBe("Installedv0.2.1Availablev0.4.0");
    expect(text("agent-setup-update-description")).toBe(
      "termiHub updates its agent on host.local so it works with this termiHub. You can " +
        "watch it in an SSH terminal."
    );
    expect(text("agent-setup-system")).toBe("For Linux on Intel or AMD (x86_64)");
    expect(details().open).toBe(false);
    expect(details().contains(document.querySelector('[role="radiogroup"]'))).toBe(true);
    expect(submit().textContent).toBe("Update");
    expect(submit().disabled).toBe(false);
  });

  it("says replace mode in plain words", async () => {
    await renderDialog(makeArchInfo(), { mode: "replace" });
    expect(text("agent-setup-replace-description")).toBe(
      "termiHub replaces the unverified agent on host.local with a verified one. You can " +
        "watch it in an SSH terminal."
    );
  });
});
