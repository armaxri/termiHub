/** Settings → Import & migration → automations (#5818, slice 11). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));
vi.mock("@/services/nativeDialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: vi.fn() }));
const apiSaveExportFile = vi.fn();
vi.mock("@/services/api", async (orig) => ({
  ...(await orig<typeof import("@/services/api")>()),
  saveExportFile: (...args: unknown[]) => apiSaveExportFile(...args),
}));
vi.mock("@/services/automationApi", () => ({
  listAutomations: vi.fn(() => Promise.resolve([])),
  importAutomation: vi.fn((a: unknown) => Promise.resolve(a)),
}));

import { readTextFile } from "@tauri-apps/plugin-fs";
import { toast } from "@/components/ui";
import { importAutomation } from "@/services/automationApi";
import { open, save } from "@/services/nativeDialog";
import { useAppStore } from "@/store/appStore";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { checkA11y } from "@/test/axe";
import { click, query } from "@/test/automationEditorHarness";
import { flushAsync } from "@/test/flushAsync";
import { inRowActionsSlot } from "@/test/settingsRowActions";
import { pressRadioArrow } from "@/test/radioKeyboard";
import { withTooltip } from "@/test/tooltip";
import type { Automation } from "@/types/generated/Automation";
import { AutomationFileSettings } from "./AutomationFileSettings";

const automation = (over: Partial<Automation>): Automation => ({
  id: "a",
  name: "Deploy",
  tags: [],
  steps: [{ kind: "send-command", command: "make" }],
  triggers: [],
  createdAt: "",
  updatedAt: "",
  ...over,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.clearAllMocks();
  useAppStore.setState(useAppStore.getInitialState());
  vi.spyOn(toast, "success").mockReturnValue("t");
  vi.spyOn(toast, "error").mockReturnValue("t");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(withTooltip(<AutomationFileSettings />)));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function importJson(file: unknown): Promise<void> {
  vi.mocked(open).mockResolvedValue("/tmp/in.json");
  vi.mocked(readTextFile).mockResolvedValue(typeof file === "string" ? file : JSON.stringify(file));
  click("import-migration-automations-import-btn");
  await flushAsync();
}
const entry = (name: string) => query(`automation-import-entry-${name}`);
const refused = (name: string) => query(`automation-import-refused-${name}`);
const title = () => query("automation-import-dialog")?.querySelector("h2")?.textContent;
const choiceTitle = () =>
  query("automation-import-choice-dialog")?.querySelector("h2")?.textContent;
async function confirmChoices(): Promise<void> {
  click("automation-import-choice-confirm");
  await flushAsync();
}
const savedCalls = () =>
  vi.mocked(importAutomation).mock.calls.map(([a, replace]) => [a.id, a.name, replace]);

describe("buttons", () => {
  it("shows import as data coming in and export as data going out (#6249, files-2)", () => {
    const glyph = (id: string) => query(id)?.querySelector("svg")?.classList;
    expect(glyph("import-migration-automations-import-btn")).toContain("lucide-download");
    expect(glyph("import-migration-automations-export-btn")).toContain("lucide-upload");
  });

  it("labels export as the other lists do: Export <things>… (#8201)", () => {
    expect(query("import-migration-automations-export-btn")?.textContent).toBe(
      "Export automations…"
    );
  });
});

describe("import", () => {
  it("says what came in, and no more when there is nothing to look at", async () => {
    await importJson({ version: 1, automations: [automation({}), automation({ name: "B" })] });
    expect(title()).toBe("Imported 2 automations");
    expect(entry("Deploy")?.textContent).toBe("Deploy: imported");
    expect(entry("B")?.textContent).toBe("B: imported");
    click("automation-import-close");
    await flushAsync();
    expect(query("automation-import-dialog")).toBeNull();
  });

  it("says how many settings were left out, count first (#6178)", async () => {
    await importJson({
      version: 1,
      automations: [{ ...automation({}), own: 1, imported: 2 }],
    });
    expect(entry("Deploy")?.textContent).toContain(
      "Left out 2 settings from a newer termiHub (“own”, “imported”)"
    );
  });

  it("says that a copy was made, under which name, when the name is taken (files-1)", async () => {
    act(() => useAppStore.setState(automationLibraryState([automation({ id: "old" })])));
    await importJson({ version: 1, automations: [automation({})] });
    await confirmChoices();
    expect(entry("Deploy (imported)")?.textContent).toBe(
      "Deploy (imported): imported as a copy, because “Deploy” is already in your library"
    );
  });

  it("says in its summary how many already existed and were added as copies (#6213)", async () => {
    act(() =>
      useAppStore.setState(
        automationLibraryState([automation({ id: "old" }), automation({ id: "o2", name: "B" })])
      )
    );
    await importJson({
      version: 1,
      automations: [automation({}), automation({ name: "B" }), automation({ name: "C" })],
    });
    await confirmChoices();
    expect(title()).toBe("Imported 3 automations");
    expect(query("automation-import-copies")?.textContent).toBe(
      "2 already existed, so they were added as copies with “(imported)” in their names. " +
        "Your automations were not changed."
    );
  });

  it("shows no copies summary when no name was taken (#6213)", async () => {
    await importJson({ version: 1, automations: [automation({})] });
    expect(query("automation-import-copies")).toBeNull();
  });

  it("says per automation what is off, runs programs, was removed and is missing", async () => {
    await importJson({
      version: 1,
      automations: [
        automation({ name: "Hot", triggers: [{ kind: "hotkey", binding: "F9" }] }),
        automation({
          name: "Local",
          steps: [{ kind: "run-local-process", program: "rm", args: [] }],
        }),
        automation({
          name: "Script",
          steps: [{ kind: "run-script", script: "x", sourcePath: "/home/u/.ssh/id" }],
        }),
        automation({ name: "Caller", steps: [{ kind: "run-automation", automationId: "gone" }] }),
      ],
    });
    expect(entry("Hot")?.textContent).toMatch(/Triggers off: Hotkey F9/);
    expect(entry("Local")?.textContent).toMatch(/Allow experimental features/);
    expect(entry("Script")?.textContent).toContain("/home/u/.ssh/id");
    expect(entry("Caller")?.textContent).toContain("Runs an automation th");
    for (const other of ["Local", "Script", "Caller"])
      expect(entry(other)?.textContent).not.toContain("Triggers off");
    expect(vi.mocked(importAutomation).mock.calls[0][0].triggersEnabled).toBe(false);
    await checkA11y(query("automation-import-dialog")!);
  });

  it("marks a workflow whose step will fail, and lists it first (#6249, files-1)", async () => {
    await importJson({
      version: 1,
      automations: [
        automation({ name: "Fine" }),
        automation({ name: "Caller", steps: [{ kind: "run-automation", automationId: "gone" }] }),
      ],
    });
    const caller = entry("Caller")!;
    expect(caller.dataset.state).toBe("fix");
    expect(caller.querySelector("svg")?.classList).toContain("lucide-triangle-alert");
    expect(caller.textContent).toContain("Caller: imported, with a step to fix");
    expect(entry("Fine")?.dataset.state).toBe("imported");
    expect(entry("Fine")?.querySelector("svg")?.classList).toContain("lucide-check");
    // What needs the user comes first.
    expect(
      caller.compareDocumentPosition(entry("Fine")!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("counts what it did not take from a newer build, and names each part", async () => {
    await importJson({
      version: 1,
      automations: [
        { ...automation({ name: "Odd" }), steps: [{ kind: "teleport" }] },
        { ...automation({ name: "Part" }), steps: [{ kind: "wait", delayMs: 1, later: 1 }] },
      ],
    });
    expect(title()).toBe("Imported 1 of 2 automations");
    expect(refused("Odd")?.textContent).toContain("teleport");
    expect(refused("Odd")?.textContent).toContain("Update termiHub");
    expect(entry("Part")?.dataset.state).toBe("partly");
    expect(entry("Part")?.textContent).toContain(
      "1 setting from a newer termiHub (“later”) in step 1"
    );
  });

  it("says that nothing was imported", async () => {
    await importJson({
      version: 1,
      automations: [{ ...automation({ name: "Odd" }), steps: [{ kind: "teleport" }] }],
    });
    expect(title()).toBe("Nothing was imported");
    expect(refused("Odd")?.textContent).toContain("teleport");
    expect(query("automation-import-show")).toBeNull();
    expect(importAutomation).not.toHaveBeenCalled();
  });

  it("names the automation of this library that a step runs", async () => {
    act(() =>
      useAppStore.setState(automationLibraryState([automation({ id: "here", name: "Cleanup" })]))
    );
    await importJson({
      version: 1,
      automations: [
        automation({ name: "Caller", steps: [{ kind: "run-automation", automationId: "here" }] }),
      ],
    });
    expect(entry("Caller")?.textContent).toContain("“Cleanup”");
  });

  it("takes a file of an older build", async () => {
    await importJson({ version: 1, macros: [{ name: "M", steps: [{ data: "x", delayMs: 0 }] }] });
    expect(entry("M")?.textContent).toBe("M: imported");
  });

  it("shows them in the sidebar, without closing it when it already shows", async () => {
    const setSidebarView = vi.fn();
    act(() => useAppStore.setState({ setSidebarView, sidebarView: "connections" }));
    await importJson({ version: 1, automations: [automation({})] });
    click("automation-import-show");
    expect(setSidebarView).toHaveBeenCalledWith("automations");
    await flushAsync();
    act(() => useAppStore.setState({ sidebarView: "automations", sidebarCollapsed: false }));
    setSidebarView.mockClear();
    await importJson({ version: 1, automations: [automation({})] });
    click("automation-import-show");
    expect(setSidebarView).not.toHaveBeenCalled();
  });

  it("imports nothing from a bad file, and says why", async () => {
    await importJson({ version: 2, automations: [automation({})] });
    expect(importAutomation).not.toHaveBeenCalled();
    expect(query("automation-import-dialog")).toBeNull();
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't import automations",
      expect.objectContaining({
        description:
          "The file was exported by a newer version of termiHub. Update termiHub to import it.",
      })
    );
  });

  it("does nothing when the dialog is canceled", async () => {
    vi.mocked(open).mockResolvedValue(null);
    click("import-migration-automations-import-btn");
    await flushAsync();
    expect(readTextFile).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("automations that already exist (#6224)", () => {
  beforeEach(() => {
    act(() =>
      useAppStore.setState(
        automationLibraryState([
          automation({ id: "old" }),
          automation({ id: "old-b", name: "Backup" }),
        ])
      )
    );
  });
  const file = {
    version: 1,
    automations: [automation({}), automation({ name: "Backup" }), automation({ name: "New" })],
  };
  const radio = (name: string, choice: string) =>
    query(`automation-import-choice-${name}-${choice}`);

  it("asks before anything is saved, with Add as copy chosen", async () => {
    await importJson(file);
    expect(importAutomation).not.toHaveBeenCalled();
    expect(query("automation-import-dialog")).toBeNull();
    expect(choiceTitle()).toBe("2 automations are already in your library");
    expect(radio("Deploy", "copy")?.getAttribute("aria-checked")).toBe("true");
    expect(radio("Backup", "copy")?.getAttribute("aria-checked")).toBe("true");
    expect(query("automation-import-choice-replace-note")).toBeNull();
    expect(query("automation-import-choice-confirm")?.textContent).toBe("Import");
    await checkA11y(query("automation-import-choice-dialog")!);
    await confirmChoices();
    expect(savedCalls().map(([, name]) => name)).toEqual([
      "Deploy (imported)",
      "Backup (imported)",
      "New",
    ]);
    expect(query("automation-import-choice-dialog")).toBeNull();
    expect(title()).toBe("Imported 3 automations");
  });

  it("names the one automation that exists in its title", async () => {
    await importJson({ version: 1, automations: [automation({})] });
    expect(choiceTitle()).toBe("“Deploy” is already in your library");
    expect(query("automation-import-choice-all-copy")).toBeNull();
  });

  it("skips the ones the user keeps, and says so", async () => {
    await importJson(file);
    click("automation-import-choice-Deploy-skip");
    await confirmChoices();
    expect(savedCalls().map(([, name]) => name)).toEqual(["Backup (imported)", "New"]);
    expect(query("automation-import-skipped-Deploy")?.textContent).toBe(
      "Deploy: skipped, the one in your library was kept"
    );
    expect(query("automation-import-copies")?.textContent).toBe(
      "1 already existed, so it was added as a copy with “(imported)” in its name. " +
        "1 was skipped. Your automations were not changed."
    );
  });

  it("replaces only when chosen, and says first what it overwrites", async () => {
    await importJson(file);
    click("automation-import-choice-Deploy-replace");
    expect(query("automation-import-choice-replace-note")?.textContent).toBe(
      "Replace overwrites “Deploy” in your library with the one in the file. " +
        "This cannot be undone. Its triggers are off until you turn them on."
    );
    expect(query("automation-import-choice-confirm")?.textContent).toBe("Import and replace");
    expect(importAutomation).not.toHaveBeenCalled();
    await confirmChoices();
    expect(savedCalls()).toEqual([
      ["old", "Deploy", true],
      [expect.any(String), "Backup (imported)", false],
      [expect.any(String), "New", false],
    ]);
    expect(entry("Deploy")?.textContent).toBe(
      "Deploy: imported, in place of the one in your library"
    );
    expect(query("automation-import-copies")?.textContent).toBe(
      "1 already existed, so it was added as a copy with “(imported)” in its name. " +
        "1 replaced the automation of that name in your library."
    );
  });

  it("chooses for all of them at once", async () => {
    await importJson(file);
    click("automation-import-choice-all-replace");
    expect(radio("Deploy", "replace")?.getAttribute("aria-checked")).toBe("true");
    expect(radio("Backup", "replace")?.getAttribute("aria-checked")).toBe("true");
    expect(query("automation-import-choice-replace-note")?.textContent).toContain(
      "“Deploy” and “Backup”"
    );
    click("automation-import-choice-all-skip");
    await confirmChoices();
    expect(savedCalls().map(([, name]) => name)).toEqual(["New"]);
  });

  it("shows All of them as one exclusive choice, Mixed when the rows differ (#7041)", async () => {
    await importJson(file);
    const all = (choice: string) =>
      query(`automation-import-choice-all-${choice}`)?.getAttribute("aria-checked");
    const allStates = () => [all("copy"), all("skip"), all("replace")];
    expect(query("automation-import-choice-all")?.getAttribute("role")).toBe("radiogroup");
    expect(query("automation-import-choice-all-copy")?.getAttribute("role")).toBe("radio");
    expect(allStates()).toEqual(["true", "false", "false"]);
    expect(query("automation-import-choice-all-mixed")).toBeNull();
    // Rows differ: nothing is selected on All of them, and it says Mixed.
    click("automation-import-choice-Deploy-replace");
    expect(allStates()).toEqual(["false", "false", "false"]);
    expect(query("automation-import-choice-all-mixed")?.textContent).toBe("Mixed");
    expect(query("automation-import-choice-all")?.getAttribute("aria-describedby")).toBe(
      "automation-import-choice-all-mixed"
    );
    await checkA11y(query("automation-import-choice-dialog")!);
    // Choosing Replace there sets every row and shows the warning.
    click("automation-import-choice-all-replace");
    expect(radio("Deploy", "replace")?.getAttribute("aria-checked")).toBe("true");
    expect(radio("Backup", "replace")?.getAttribute("aria-checked")).toBe("true");
    expect(allStates()).toEqual(["false", "false", "true"]);
    expect(query("automation-import-choice-all-mixed")).toBeNull();
    expect(query("automation-import-choice-replace-note")?.textContent).toContain(
      "This cannot be undone."
    );
    // Clicking the chosen option again keeps it: a radio does not uncheck.
    click("automation-import-choice-all-replace");
    expect(allStates()).toEqual(["false", "false", "true"]);
    click("automation-import-choice-all-copy");
    expect(radio("Deploy", "copy")?.getAttribute("aria-checked")).toBe("true");
    expect(query("automation-import-choice-replace-note")).toBeNull();
  });

  it("says on Replace that it cannot be undone (#7041)", async () => {
    await importJson(file);
    for (const testid of [
      "automation-import-choice-all-replace",
      "automation-import-choice-Deploy-replace",
    ]) {
      expect(query(testid)?.closest("label")?.getAttribute("title")).toBe(
        "Overwrites the one in your library. This cannot be undone."
      );
    }
  });

  it("moves within All of them with the arrow keys (#7041)", async () => {
    await importJson(file);
    const copy = query("automation-import-choice-all-copy") as HTMLElement;
    act(() => copy.focus());
    await pressRadioArrow(copy, "ArrowRight");
    expect(document.activeElement).toBe(query("automation-import-choice-all-skip"));
    // Moving selects, as in the rows: every row is now skipped.
    expect(radio("Deploy", "skip")?.getAttribute("aria-checked")).toBe("true");
    expect(radio("Backup", "skip")?.getAttribute("aria-checked")).toBe("true");
  });

  it("says that nothing was imported when every one was skipped", async () => {
    await importJson({ version: 1, automations: [automation({})] });
    click("automation-import-choice-Deploy-skip");
    await confirmChoices();
    expect(importAutomation).not.toHaveBeenCalled();
    expect(title()).toBe("Nothing was imported");
    expect(query("automation-import-skipped-Deploy")).not.toBeNull();
  });

  it("saves nothing when canceled", async () => {
    await importJson(file);
    click("automation-import-choice-cancel");
    await flushAsync();
    expect(importAutomation).not.toHaveBeenCalled();
    expect(query("automation-import-choice-dialog")).toBeNull();
    expect(query("automation-import-dialog")).toBeNull();
  });
});

describe("row (#8064)", () => {
  it("puts its buttons in the shared row actions slot", () => {
    for (const id of [
      "import-migration-automations-import-btn",
      "import-migration-automations-export-btn",
    ]) {
      expect(inRowActionsSlot(query(id)), id).toBe(true);
    }
  });
});

describe("export", () => {
  it("is off without automations", () => {
    const button = query("import-migration-automations-export-btn") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("writes the whole library as one list", async () => {
    vi.mocked(save).mockResolvedValue("/tmp/out.json");
    act(() =>
      useAppStore.setState(
        automationLibraryState([automation({}), automation({ id: "b", name: "B" })])
      )
    );
    click("import-migration-automations-export-btn");
    expect(query("automation-export-picker-count")!.textContent).toBe(
      "2 of 2 automations selected"
    );
    click("automation-export-submit");
    await flushAsync();
    const file = JSON.parse(apiSaveExportFile.mock.calls[0][1] as string);
    expect(file.version).toBe(1);
    expect(file.automations.map((a: Automation) => a.name)).toEqual(["Deploy", "B"]);
    expect(toast.success).toHaveBeenCalledWith("Exported 2 automations");
  });
  // #8203: the picker, and what a partial export writes.
  const runs = (automationId: string) => ({ kind: "run-automation" as const, automationId });
  function library(): void {
    act(() =>
      useAppStore.setState(
        automationLibraryState([
          automation({ id: "a", name: "Deploy", steps: [runs("b")] }),
          automation({ id: "b", name: "Build", steps: [runs("c")] }),
          automation({ id: "c", name: "Lint" }),
          automation({ id: "d", name: "Other" }),
        ])
      )
    );
  }
  const ticked = (id: string) =>
    query(`automation-export-picker-check-${id}`)!.getAttribute("aria-checked");
  async function exportFile(): Promise<{ automations: Automation[]; folders?: unknown }> {
    vi.mocked(save).mockResolvedValue("/tmp/out.json");
    click("automation-export-submit");
    await flushAsync();
    return JSON.parse(apiSaveExportFile.mock.calls[0][1] as string);
  }

  it("writes only the ticked automations", async () => {
    library();
    click("import-migration-automations-export-btn");
    click("automation-export-picker-select-all"); // all off
    click("automation-export-picker-check-d");
    const file = await exportFile();
    expect(file.automations.map((a) => a.name)).toEqual(["Other"]);
    expect(toast.success).toHaveBeenCalledWith("Exported 1 automation");
  });

  it("ticks the automations one runs, directly and through another", async () => {
    library();
    click("import-migration-automations-export-btn");
    click("automation-export-picker-select-all");
    expect(ticked("b")).toBe("false");
    click("automation-export-picker-check-a");
    expect([ticked("a"), ticked("b"), ticked("c"), ticked("d")]).toEqual([
      "true",
      "true",
      "true",
      "false",
    ]);
    expect(query("automation-export-picker-row-a")!.textContent).toContain("Runs “Build”, “Lint”");
    const file = await exportFile();
    expect(file.automations.map((a) => a.name)).toEqual(["Deploy", "Build", "Lint"]);
  });

  it("says when a called automation is left out, and adds it back", async () => {
    library();
    click("import-migration-automations-export-btn");
    click("automation-export-picker-check-c");
    expect(query("automation-export-picker-missing")!.textContent).toContain("“Lint”");
    click("automation-export-picker-add-missing");
    expect(query("automation-export-picker-missing")).toBeNull();
    expect(ticked("c")).toBe("true");
  });

  it("writes the folders of a pick as paths, not the empty ones", async () => {
    act(() =>
      useAppStore.setState({
        ...automationLibraryState([
          automation({ id: "a", name: "Deploy", folderId: "f1" }),
          automation({ id: "b", name: "B" }),
        ]),
        automationFolders: [
          { id: "f1", name: "Prod", parentId: null, isExpanded: true },
          { id: "f2", name: "Empty", parentId: null, isExpanded: true },
        ],
      })
    );
    click("import-migration-automations-export-btn");
    expect(query("automation-export-picker-folder-f1")).not.toBeNull();
    expect(query("automation-export-picker-folder-f2")).toBeNull();
    click("automation-export-picker-check-b");
    const file = await exportFile();
    expect(file.automations).toEqual([
      expect.objectContaining({ name: "Deploy", folderPath: ["Prod"] }),
    ]);
    expect(file.folders).toBeUndefined();
  });

  it("exports nothing while nothing is ticked", () => {
    library();
    click("import-migration-automations-export-btn");
    click("automation-export-picker-select-all");
    expect((query("automation-export-submit") as HTMLButtonElement).disabled).toBe(true);
  });
});
