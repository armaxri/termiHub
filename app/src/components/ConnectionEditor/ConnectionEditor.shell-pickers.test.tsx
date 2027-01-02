import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { SHELL_PATH_CHECK_DEBOUNCE_MS } from "@/hooks/useShellPathCheck";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";

// ---------------------------------------------------------------------------
// #9582 (on #9502): the local Shell is the detected-target picker. A shell the
// list lacks is typed into it as a path and saved as Custom... with its
// customShellPath; there is no separate path field. A typed path is checked as
// you type, the same check as Settings ▸ Default shell ▸ Other shell…: one that
// cannot start shows why under the field and blocks Save ("Fix:").
//
// #9654: the field names a shell as its list does ("Git Bash", stored
// `gitbash`), and an empty Shell means the marked default in Local as in
// Docker: no "required" error, a placeholder naming the default, and the
// default saved for it.
// ---------------------------------------------------------------------------

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mockedInvoke = vi.mocked(invoke);

/** The local shell's connection fields, as the backend schema declares them. */
const LOCAL_TYPE: ConnectionTypeInfo = {
  typeId: "local",
  displayName: "Local shell",
  icon: "local",
  schema: {
    groups: [
      {
        key: "connection",
        label: "Connection",
        fields: [
          {
            key: "shell",
            label: "Shell",
            fieldType: {
              type: "select",
              options: [
                { value: "zsh", label: "zsh (default)", description: "/bin/zsh" },
                { value: "bash", label: "bash", description: "/bin/bash" },
                { value: "gitbash", label: "gitbash", description: "C:\\Git\\bin\\bash.exe" },
                { value: "custom", label: "Custom..." },
              ],
            },
            required: true,
            default: "zsh",
          },
          {
            key: "customShellPath",
            label: "Shell executable path",
            fieldType: { type: "filePath", kind: "file" },
            required: true,
            visibleWhen: { field: "shell", equals: "custom" },
          },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

/** Docker's Shell, as the backend schema declares it: suggestions, Auto first. */
const DOCKER_TYPE: ConnectionTypeInfo = {
  typeId: "docker",
  displayName: "Docker",
  icon: "docker",
  schema: {
    groups: [
      {
        key: "docker",
        label: "Docker",
        fields: [
          {
            key: "shell",
            label: "Shell",
            fieldType: {
              type: "combobox",
              options: [
                { value: "", label: "Auto" },
                { value: "bash", label: "bash" },
                { value: "sh", label: "sh" },
              ],
            },
            required: false,
            placeholder: "Auto",
          },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

function savedLocal(config: Record<string, unknown>, type = "local"): SavedConnection {
  return {
    id: "conn-custom",
    name: "My shell",
    config: { type, config },
    folderId: null,
  } as SavedConnection;
}

let container: HTMLDivElement;
let root: Root;
let pathProblem: string | null;

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function setInput(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

/** Let the debounced path check run and its answer land. */
async function settleCheck(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SHELL_PATH_CHECK_DEBOUNCE_MS + 10);
  });
  await flush();
}

async function openSaved(config: Record<string, unknown>, type = "local"): Promise<void> {
  seedConnectionsRegion({ connections: [savedLocal(config, type)] });
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId="tab-custom-shell"
          meta={{ connectionId: "conn-custom", folderId: null }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
  await flush();
}

function saveBlocked(): boolean {
  return q("connection-editor-save")?.getAttribute("aria-disabled") === "true";
}

function shellInput(): HTMLInputElement {
  const input = q("field-shell") as HTMLInputElement | null;
  if (!input) throw new Error("Shell picker not shown");
  return input;
}

function savedConfig(): Record<string, unknown> {
  const updateConnection = useAppStore.getState().updateConnection as ReturnType<typeof vi.fn>;
  expect(updateConnection).toHaveBeenCalledTimes(1);
  const saved = updateConnection.mock.calls[0][0] as SavedConnection;
  return (saved.config as unknown as { config: Record<string, unknown> }).config;
}

async function save(): Promise<void> {
  act(() => (q("connection-editor-save") as HTMLButtonElement).click());
  await flush();
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetRuntimeCache();
  pathProblem = null;
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    connectionTypes: [LOCAL_TYPE, DOCKER_TYPE],
    credentialStoreStatus: { mode: "none", status: "unlocked" },
    updateConnection: vi.fn(),
  });
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "check_custom_shell_path") return Promise.resolve(pathProblem);
    if (cmd === "rescan_connection_type") return Promise.resolve([LOCAL_TYPE]);
    if (cmd === "check_docker_available") return Promise.resolve(false);
    if (cmd === "check_podman_available") return Promise.resolve(false);
    if (cmd === "resolve_credential") return Promise.resolve(null);
    return Promise.resolve(undefined);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function pathChecks(): unknown[] {
  return mockedInvoke.mock.calls.filter(([cmd]) => cmd === "check_custom_shell_path");
}

describe("ConnectionEditor — local Shell picker (#9582)", () => {
  it("lists the detected shells with the default marked, and no Custom... entry", async () => {
    await openSaved({ shell: "bash" });
    expect(shellInput().getAttribute("role")).toBe("combobox");
    expect(shellInput().value).toBe("Bash");
    expect(q("field-customShellPath")).toBeNull();
    expect(q("field-shell-status")?.textContent).toBe("3 shells found");
    expect(q("field-shell-note")?.textContent).toBe("Runs /bin/bash");

    act(() => (q("field-shell-toggle") as HTMLButtonElement).click());
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map((o) => o.getAttribute("data-value"))).toEqual(["zsh", "bash", "gitbash"]);
    expect(options[0].textContent).toBe("Zshdefault/bin/zsh");
    expect(pathChecks()).toEqual([]);
  });

  it("refreshes the shell list through a rescan of the local type", async () => {
    await openSaved({ shell: "zsh" });
    expect(mockedInvoke.mock.calls.some(([cmd]) => cmd === "rescan_connection_type")).toBe(false);
    act(() => (q("field-shell-refresh") as HTMLButtonElement).click());
    await flush();
    expect(mockedInvoke).toHaveBeenCalledWith("rescan_connection_type", { typeId: "local" });
  });

  it("opens a saved Custom... shell with its path in the picker", async () => {
    pathProblem = null;
    await openSaved({ shell: "custom", customShellPath: "/bin/ksh" });
    await settleCheck();
    expect(shellInput().value).toBe("/bin/ksh");
    expect(pathChecks()[pathChecks().length - 1]).toEqual([
      "check_custom_shell_path",
      { path: "/bin/ksh" },
    ]);
    expect(q("field-shell-error")).toBeNull();
    expect(saveBlocked()).toBe(false);
  });

  it("saves a typed path as Custom... with its customShellPath", async () => {
    pathProblem = null;
    await openSaved({ shell: "zsh" });
    setInput(shellInput(), "/opt/bin/xonsh");
    await settleCheck();
    await save();
    expect(savedConfig()).toMatchObject({ shell: "custom", customShellPath: "/opt/bin/xonsh" });
  });

  it("saves a picked shell over a saved Custom... one", async () => {
    await openSaved({ shell: "custom", customShellPath: "/bin/ksh" });
    setInput(shellInput(), "zsh");
    await settleCheck();
    await save();
    expect(savedConfig()).toMatchObject({ shell: "zsh" });
  });

  it("saves the default shell for a Shell cleared by hand (#9654)", async () => {
    await openSaved({ shell: "bash" });
    setInput(shellInput(), "");
    await settleCheck();
    expect(shellInput().value).toBe("");
    expect(shellInput().getAttribute("placeholder")).toBe("Default (Zsh)");
    expect(saveBlocked()).toBe(false);
    await save();
    expect(savedConfig()).toMatchObject({ shell: "zsh" });
  });

  it("shows a picked shell by its name and saves its kind (#9654)", async () => {
    await openSaved({ shell: "zsh" });
    act(() => (q("field-shell-toggle") as HTMLButtonElement).click());
    const gitBash = document.querySelector('[role="option"][data-value="gitbash"]') as HTMLElement;
    expect(gitBash.textContent).toContain("Git Bash");
    act(() => gitBash.click());
    await settleCheck();
    expect(shellInput().value).toBe("Git Bash");
    expect(q("field-shell-error")).toBeNull();
    await save();
    expect(savedConfig()).toMatchObject({ shell: "gitbash" });
    expect(savedConfig()).not.toHaveProperty("customShellPath");
  });

  it("saves a typed shell name as its kind, not as a custom path (#9654)", async () => {
    await openSaved({ shell: "zsh" });
    setInput(shellInput(), "git bash");
    await settleCheck();
    expect(shellInput().value).toBe("Git Bash");
    await save();
    expect(savedConfig()).toMatchObject({ shell: "gitbash" });
    expect(savedConfig()).not.toHaveProperty("customShellPath");
  });

  it("treats an empty Shell as the default shell, as Docker does (#9654)", async () => {
    await openSaved({ shell: "custom", customShellPath: "" });
    expect(shellInput().value).toBe("");
    expect(shellInput().getAttribute("placeholder")).toBe("Default (Zsh)");
    expect(shellInput().hasAttribute("aria-required")).toBe(false);
    expect(saveBlocked()).toBe(false);
    expect(q("connection-editor-still-needed")?.textContent ?? "").not.toContain("shell");
    // A blank path is not looked up.
    expect(pathChecks()).toEqual([]);

    await save();
    expect(q("field-shell-error")).toBeNull();
    expect(savedConfig()).toMatchObject({ shell: "zsh" });
  });

  it("checks a typed path as you type and blocks Save with the reason", async () => {
    pathProblem = "notFound";
    await openSaved({ shell: "zsh" });
    setInput(shellInput(), "/opt/missing/mysh");
    await settleCheck();

    const checks = pathChecks();
    expect(checks[checks.length - 1]).toEqual([
      "check_custom_shell_path",
      { path: "/opt/missing/mysh" },
    ]);
    // Shown at once, without leaving the field, like Settings' Other shell….
    expect(q("field-shell-error")?.textContent).toBe(
      "The shell program /opt/missing/mysh was not found."
    );
    expect(saveBlocked()).toBe(true);
    expect(q("connection-editor-still-needed")?.textContent ?? "").toMatch(/Fix:.*shell/);
  });

  it("says a folder or a non-executable file is not a program", async () => {
    pathProblem = "isDirectory";
    await openSaved({ shell: "custom", customShellPath: "/opt" });
    await settleCheck();
    expect(q("field-shell-error")?.textContent).toBe(
      "The shell program /opt is a directory, not a program."
    );
    expect(saveBlocked()).toBe(true);
  });

  it("says a saved shell that is not installed is not installed", async () => {
    pathProblem = "notFound";
    await openSaved({ shell: "fish" });
    await settleCheck();
    expect(shellInput().value).toBe("Fish");
    expect(pathChecks()[pathChecks().length - 1]).toEqual([
      "check_custom_shell_path",
      { path: "fish" },
    ]);
    expect(q("field-shell-error")?.textContent).toBe("Fish is not installed on this computer.");
    expect(saveBlocked()).toBe(true);
    // The shared invalid state, one error line, no neutral hint beside it (#10268).
    expect(shellInput().getAttribute("aria-invalid")).toBe("true");
    expect(shellInput().getAttribute("aria-describedby")).toContain(q("field-shell-error")!.id);
    expect(q("field-shell-error")?.classList.contains("ui-field__msg")).toBe(true);
    expect(q("field-shell-unlisted")).toBeNull();
    expect(
      document.querySelectorAll('[data-testid="dynamic-field-shell"] .ui-field__msg')
    ).toHaveLength(1);
  });
});

describe("ConnectionEditor — Docker Shell picker (#9582)", () => {
  it("offers the suggestions on the shared picker, Auto marked default, without a status line", async () => {
    await openSaved({ shell: "zsh" }, "docker");
    expect(shellInput().getAttribute("role")).toBe("combobox");
    expect(shellInput().closest(".ui-target-picker__row")).not.toBeNull();
    expect(shellInput().value).toBe("zsh");
    expect(q("field-shell-status")).toBeNull();
    expect(q("field-shell-refresh")).toBeNull();

    act(() => (q("field-shell-toggle") as HTMLButtonElement).click());
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(["Autodefault", "bash", "sh"]);
    expect(pathChecks()).toEqual([]);
  });

  it("treats an empty Shell as Auto, the default, with the same rule as Local (#9654)", async () => {
    await openSaved({ shell: "" }, "docker");
    expect(shellInput().value).toBe("");
    expect(shellInput().getAttribute("placeholder")).toBe("Auto");
    expect(shellInput().hasAttribute("aria-required")).toBe(false);
    expect(saveBlocked()).toBe(false);
    await save();
    expect(q("field-shell-error")).toBeNull();
    expect(savedConfig().shell ?? "").toBe("");
  });

  it("keeps a typed shell as it is", async () => {
    await openSaved({ shell: "bash" }, "docker");
    setInput(shellInput(), "/usr/bin/fish");
    await flush();
    await save();
    expect(savedConfig()).toMatchObject({ shell: "/usr/bin/fish" });
    expect(savedConfig()).not.toHaveProperty("customShellPath");
  });
});
