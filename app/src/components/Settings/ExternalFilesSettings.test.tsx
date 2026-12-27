import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { ExternalFilesSettings } from "./ExternalFilesSettings";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

const dialogSave = vi.fn();
const dialogOpen = vi.fn();
vi.mock("@/services/nativeDialog", () => ({
  save: (...args: unknown[]) => dialogSave(...args),
  open: (...args: unknown[]) => dialogOpen(...args),
}));

const fsWriteTextFile = vi.fn();
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: (...args: unknown[]) => fsWriteTextFile(...args),
}));

const mockedInvoke = vi.mocked(invoke);

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ExternalFilesSettings />
      </TooltipProvider>
    );
  });
}

function query(testId: string): Element | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** Find a button by its (trimmed) label text — labels survive the primitive migration. */
function buttonByText(text: string): HTMLButtonElement | null {
  const buttons = Array.from(container.querySelectorAll("button"));
  return (buttons.find((b) => b.textContent?.trim() === text) as HTMLButtonElement) ?? null;
}

describe("ExternalFilesSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    mockedInvoke.mockResolvedValue(undefined);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("offers Reload only when there is a file to reload (#5860, #8407)", () => {
    seedSettings({ externalConnectionFiles: [] });
    render();
    // Unavailable, but focusable so its tooltip can say why.
    expect(buttonByText("Reload")?.getAttribute("aria-disabled")).toBe("true");
    seedSettings({ externalConnectionFiles: [{ path: "/shared/team.json", enabled: true }] });
    render();
    expect(buttonByText("Reload")?.hasAttribute("aria-disabled")).toBe(false);
    expect(buttonByText("Reload")?.disabled).toBe(false);
  });

  it("does not reload an empty list and says why (#8407)", async () => {
    seedSettings({ externalConnectionFiles: [] });
    render();
    const reload = buttonByText("Reload") as HTMLButtonElement;
    const before = mockedInvoke.mock.calls.length;
    act(() => {
      reload.click();
    });
    expect(mockedInvoke.mock.calls.length).toBe(before);
    await act(async () => {
      reload.focus();
    });
    const tip = document.querySelector('[role="tooltip"]');
    expect(tip?.textContent).toContain("No files to reload yet.");
  });

  it("makes Add file the shared secondary section add action (#8407)", () => {
    render();
    const add = query("external-files-add") as HTMLButtonElement | null;
    expect(add?.className).toContain("ui-btn--secondary");
    expect(add?.className).not.toContain("ui-btn--primary");
    // Same as the other settings lists' add actions (e.g. Shared credentials).
    expect(add?.querySelector("svg")).not.toBeNull();
  });

  it("renders the migrated action buttons using the shared primitive", () => {
    render();
    const add = query("external-files-add") as HTMLButtonElement | null;
    expect(add).not.toBeNull();
    expect(add?.tagName).toBe("BUTTON");
    expect(buttonByText("Reload")).not.toBeNull();
    expect(buttonByText("Create file")).not.toBeNull();
  });

  it("toggles the create-file prompt when 'Create file' is clicked", () => {
    render();
    expect(container.querySelector(".settings-panel__create-prompt")).toBeNull();
    act(() => {
      buttonByText("Create file")?.click();
    });
    expect(container.querySelector(".settings-panel__create-prompt")).not.toBeNull();
    // Save + Cancel are now shared Button primitives.
    expect(buttonByText("Save")?.className).toContain("ui-btn--primary");
    expect(buttonByText("Cancel")?.className).toContain("ui-btn--secondary");
  });

  it("hides the create-file prompt when Cancel is clicked", () => {
    render();
    act(() => {
      buttonByText("Create file")?.click();
    });
    act(() => {
      buttonByText("Cancel")?.click();
    });
    expect(container.querySelector(".settings-panel__create-prompt")).toBeNull();
  });

  /** Open the create prompt and press its Save button. */
  async function createFile() {
    act(() => {
      buttonByText("Create file")?.click();
    });
    await act(async () => {
      buttonByText("Save")?.click();
    });
  }

  // #7687: the new file is saved atomically by the backend, never truncated
  // in place by the webview's writeTextFile.
  it("saves a new file through the atomic backend save, not writeTextFile", async () => {
    seedSettings({ externalConnectionFiles: [] });
    dialogSave.mockResolvedValueOnce("/shared/team.json");
    render();

    await createFile();

    const call = mockedInvoke.mock.calls.find(([cmd]) => cmd === "save_export_file");
    expect(call).toBeDefined();
    const args = call?.[1] as { path: string; text: string; privateFile: boolean };
    expect(args.path).toBe("/shared/team.json");
    expect(args.privateFile).toBe(false);
    expect(JSON.parse(args.text)).toEqual({
      name: "Shared Connections",
      version: "1",
      folders: [],
      connections: [],
    });
    expect(fsWriteTextFile).not.toHaveBeenCalled();
    expect(container.querySelector(".settings-panel__create-prompt")).toBeNull();
  });

  it("shows a failed save in place and does not add the file (#7687)", async () => {
    seedSettings({ externalConnectionFiles: [] });
    dialogSave.mockResolvedValueOnce("/shared/team.json");
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "save_export_file") {
        throw "Could not save team.json: disk full. The file that was there is left unchanged.";
      }
      return undefined;
    });
    render();

    await createFile();

    expect(query("external-files-create-error")?.textContent).toContain("disk full");
    expect(container.querySelector(".settings-panel__create-prompt")).not.toBeNull();
    expect(container.textContent).toContain("No external connection files configured.");
  });

  it("shows the empty state when no external files are configured", () => {
    render();
    expect(container.textContent).toContain("No external connection files configured.");
  });

  // #9679: the list is the shared ExternalFileList the agent editor also draws.
  describe("shared external file list (#9679)", () => {
    const TEAM = { path: "/shared/team.json", enabled: true };

    it("draws its rows through the shared list", () => {
      seedSettings({ externalConnectionFiles: [TEAM] });
      render();
      const rows = container.querySelectorAll('[data-testid="external-file-row"]');
      expect(rows).toHaveLength(1);
      expect(rows[0].textContent).toContain("/shared/team.json");
    });

    it("adds a picked file", async () => {
      seedSettings({ externalConnectionFiles: [] });
      dialogOpen.mockResolvedValueOnce("/shared/team.json");
      render();
      await act(async () => {
        (query("external-files-add") as HTMLButtonElement).click();
      });
      expect(container.querySelectorAll('[data-testid="external-file-row"]')).toHaveLength(1);
      expect(query("external-file-duplicate")).toBeNull();
    });

    it("says so in place when the picked file is already listed", async () => {
      seedSettings({ externalConnectionFiles: [TEAM] });
      dialogOpen.mockResolvedValueOnce("/shared/team.json");
      render();
      await act(async () => {
        (query("external-files-add") as HTMLButtonElement).click();
      });
      expect(query("external-file-duplicate")?.textContent).toContain("already in the list");
      expect(container.querySelectorAll('[data-testid="external-file-row"]')).toHaveLength(1);
    });

    it("toggles a file", async () => {
      seedSettings({ externalConnectionFiles: [TEAM] });
      render();
      await act(async () => {
        (query("external-file-toggle") as HTMLElement).click();
      });
      expect(query("external-file-toggle")?.getAttribute("aria-checked")).toBe("false");
    });

    it("removes a file and falls back to the empty state", async () => {
      seedSettings({ externalConnectionFiles: [TEAM] });
      render();
      await act(async () => {
        (query("external-file-remove") as HTMLButtonElement).click();
      });
      expect(query("external-file-row")).toBeNull();
      expect(container.textContent).toContain("No external connection files configured.");
    });
  });

  it("keeps the header actions in their own wrapping group beside the title (#4728)", () => {
    render();
    const header = container.querySelector(".settings-panel__section-header");
    expect(header).not.toBeNull();
    // Title first, then one actions group: the header can wrap the group below
    // the title as a unit instead of squeezing the title next to the buttons.
    const children = Array.from(header?.children ?? []);
    expect(children).toHaveLength(2);
    expect(children[0].tagName).toBe("H3");
    expect(children[0].textContent).toBe("External connection files");
    expect(children[1].classList.contains("settings-panel__section-actions")).toBe(true);
    const actions = children[1];
    // Every header control, including the Add button, lives in that group.
    expect(actions.contains(query("external-files-add"))).toBe(true);
    expect(actions.contains(buttonByText("Reload"))).toBe(true);
    expect(actions.contains(buttonByText("Create file"))).toBe(true);
  });
});

// The #4728 regression is a layout one jsdom cannot measure (the Add button sat
// off-screen at 800x600), so pin the stylesheet's load-bearing wrap rules.
describe("SettingsPanel.css – section header wraps instead of clipping (#4728)", () => {
  // Vitest runs from the repo root, so resolve the stylesheet against cwd.
  const css = readFileSync("app/src/components/Settings/SettingsPanel.css", "utf8");

  /** Return the declaration body of `<selector> { ... }` (first match), or "". */
  function ruleBody(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = css.match(new RegExp(escaped + "\\s*\\{([^}]*)\\}"));
    return match ? match[1] : "";
  }

  it("wraps the header so the actions move below the title when narrow", () => {
    const header = ruleBody(".settings-panel__section-header");
    expect(header).toContain("display: flex");
    expect(header).toContain("flex-wrap: wrap");
  });

  it("wraps the actions group so a long button strip never overflows", () => {
    const actions = ruleBody(".settings-panel__section-actions");
    expect(actions).toContain("flex-wrap: wrap");
  });

  it("lets a long header title break instead of forcing the row wider", () => {
    const title = ruleBody(".settings-panel__section-header > :is(h3, h4)");
    expect(title).toContain("min-width: 0");
    expect(title).toContain("overflow-wrap: break-word");
  });

  it("wraps the create-file prompt so Save and Cancel stay reachable", () => {
    expect(ruleBody(".settings-panel__create-prompt")).toContain("flex-wrap: wrap");
  });
});
