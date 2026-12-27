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
// #9502: Shell ▸ Custom... needs a shell executable path. An empty one blocks
// Save ("Still needed"), and a typed one is checked as you type, the same
// check as Settings ▸ Default shell ▸ Other shell…: a path that cannot start
// shows why under the field and blocks Save ("Fix:").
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
                { value: "zsh", label: "Zsh" },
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

function savedLocal(config: Record<string, unknown>): SavedConnection {
  return {
    id: "conn-custom",
    name: "My shell",
    config: { type: "local", config },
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

async function openSaved(config: Record<string, unknown>): Promise<void> {
  seedConnectionsRegion({ connections: [savedLocal(config)] });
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

function pathInput(): HTMLInputElement {
  const input = q("field-customShellPath") as HTMLInputElement | null;
  if (!input) throw new Error("Shell executable path field not shown");
  return input;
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
    connectionTypes: [LOCAL_TYPE],
    credentialStoreStatus: { mode: "none", status: "unlocked" },
    updateConnection: vi.fn(),
  });
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "check_custom_shell_path") return Promise.resolve(pathProblem);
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

describe("ConnectionEditor — Custom... shell path (#9502)", () => {
  it("blocks Save while Custom... has no path, and says it is still needed", async () => {
    await openSaved({ shell: "custom", customShellPath: "" });
    pathInput();
    expect(saveBlocked()).toBe(true);
    expect(q("connection-editor-still-needed")?.textContent ?? "").toContain(
      "shell executable path"
    );
    // A blank path is not looked up.
    expect(pathChecks()).toEqual([]);

    const updateConnection = useAppStore.getState().updateConnection as ReturnType<typeof vi.fn>;
    act(() => (q("connection-editor-save") as HTMLButtonElement).click());
    await flush();
    expect(updateConnection).not.toHaveBeenCalled();
    expect(q("field-customShellPath-error")?.textContent).toContain(
      "Shell executable path is required"
    );
  });

  it("checks a typed path as you type and blocks Save with the reason", async () => {
    pathProblem = "notFound";
    await openSaved({ shell: "custom", customShellPath: "" });
    setInput(pathInput(), "/opt/missing/mysh");
    await settleCheck();

    const checks = pathChecks();
    expect(checks[checks.length - 1]).toEqual([
      "check_custom_shell_path",
      { path: "/opt/missing/mysh" },
    ]);
    // Shown at once, without leaving the field, like Settings' Other shell….
    expect(q("field-customShellPath-error")?.textContent).toBe(
      "The shell program /opt/missing/mysh was not found."
    );
    expect(saveBlocked()).toBe(true);
    expect(q("connection-editor-still-needed")?.textContent ?? "").toMatch(
      /Fix:.*shell executable path/
    );
  });

  it("says a folder or a non-executable file is not a program", async () => {
    pathProblem = "isDirectory";
    await openSaved({ shell: "custom", customShellPath: "/opt" });
    await settleCheck();
    expect(q("field-customShellPath-error")?.textContent).toBe(
      "The shell program /opt is a directory, not a program."
    );
    expect(saveBlocked()).toBe(true);
  });

  it("lets a path that starts save", async () => {
    pathProblem = null;
    await openSaved({ shell: "custom", customShellPath: "/bin/zsh" });
    await settleCheck();
    expect(pathChecks().length).toBeGreaterThan(0);
    expect(q("field-customShellPath-error")).toBeNull();
    expect(saveBlocked()).toBe(false);
  });

  it("does not ask for a path when another shell is picked", async () => {
    await openSaved({ shell: "zsh" });
    expect(q("field-customShellPath")).toBeNull();
    expect(saveBlocked()).toBe(false);
    expect(pathChecks()).toEqual([]);
  });
});
