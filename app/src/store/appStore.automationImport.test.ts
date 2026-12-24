/** Importing automations through the store (#1677, #5818 slice 11). */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));
vi.mock("@/services/automationApi", () => ({
  listAutomations: vi.fn(() => Promise.resolve([])),
  // Only an import marks it as one (#6019).
  saveAutomation: vi.fn(() => Promise.reject(new Error("not for a file"))),
  importAutomation: vi.fn((a: unknown) => Promise.resolve(a)),
  listAutomationFolders: vi.fn(() => Promise.resolve([])),
  saveAutomationFolders: vi.fn(() => Promise.resolve()),
}));

import { listAutomations, importAutomation, saveAutomationFolders } from "@/services/automationApi";
import type { Automation } from "@/types/generated/Automation";
import { matchHotkeyAutomation } from "@/services/workflowTriggers";
import { useAppStore } from "./appStore";
import { automationLibraryState } from "./slices/automationStoreState";

const macroFile = (...names: string[]) =>
  JSON.stringify({
    version: 1,
    macros: names.map((name) => ({ name, steps: [{ data: "ls\r", delayMs: 0 }] })),
  });
const stored: Automation = {
  id: "s",
  name: "Deploy",
  tags: [],
  steps: [],
  triggers: [],
  createdAt: "",
  updatedAt: "",
};

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
  vi.mocked(listAutomations).mockResolvedValue([]);
  vi.mocked(importAutomation).mockImplementation((a) => Promise.resolve(a));
  vi.mocked(saveAutomationFolders).mockResolvedValue();
});

describe("importAutomations", () => {
  it("saves every entry under a fresh id and a free name, then reloads once", async () => {
    useAppStore.setState(automationLibraryState([stored]));
    const result = await useAppStore.getState().importAutomations(macroFile("Deploy", "Login"));
    const saved = vi.mocked(importAutomation).mock.calls.map(([a]) => a);
    expect(saved.map((a) => a.name)).toEqual(["Deploy (imported)", "Login"]);
    expect(saved.every((a) => a.id.startsWith("automation-"))).toBe(true);
    expect(result.automations).toEqual(saved);
    expect(listAutomations).toHaveBeenCalledTimes(1);
  });

  it("touches nothing for a malformed file", async () => {
    await expect(useAppStore.getState().importAutomations("{}")).rejects.toThrow(
      "holds no automations"
    );
    expect(importAutomation).not.toHaveBeenCalled();
    expect(listAutomations).not.toHaveBeenCalled();
  });

  it("says how far it came when saving fails, and shows what was saved", async () => {
    vi.mocked(importAutomation)
      .mockImplementationOnce((a) => Promise.resolve(a))
      .mockRejectedValueOnce(new Error("disk full"));
    await expect(
      useAppStore.getState().importAutomations(macroFile("A", "B", "C"))
    ).rejects.toThrow("“B” could not be saved (disk full). Imported 1 of 3.");
    expect(listAutomations).toHaveBeenCalledTimes(1);
  });

  it("replaces under the stored id when the user chose it, and tells the backend (#6224)", async () => {
    useAppStore.setState(automationLibraryState([stored]));
    const result = await useAppStore
      .getState()
      .importAutomations(macroFile("Deploy", "Login"), { Deploy: "replace" });
    const calls = vi.mocked(importAutomation).mock.calls;
    expect(calls.map(([a, replace]) => [a.id === "s", a.name, replace])).toEqual([
      [true, "Deploy", true],
      [false, "Login", false],
    ]);
    expect(result.entries[0].replaced).toBe(true);
  });

  it("saves nothing for the ones the user skips (#6224)", async () => {
    useAppStore.setState(automationLibraryState([stored]));
    const result = await useAppStore
      .getState()
      .importAutomations(macroFile("Deploy", "Login"), { Deploy: "skip" });
    expect(vi.mocked(importAutomation).mock.calls.map(([a]) => a.name)).toEqual(["Login"]);
    expect(result.skipped).toEqual(["Deploy"]);
  });
});

describe("automationImportConflicts (#6224)", () => {
  it("names the automations of a file that exist, and saves nothing", () => {
    useAppStore.setState(automationLibraryState([stored]));
    expect(useAppStore.getState().automationImportConflicts(macroFile("Deploy", "Login"))).toEqual([
      { name: "Deploy", existingId: "s" },
    ]);
    expect(importAutomation).not.toHaveBeenCalled();
  });

  it("rejects a malformed file as the import does", () => {
    expect(() => useAppStore.getState().automationImportConflicts("{}")).toThrow(
      "holds no automations"
    );
  });
});

describe("an imported hotkey (#6701)", () => {
  const HOTKEY = "Ctrl+Alt+Shift+F9";
  const press = () =>
    new KeyboardEvent("keydown", { key: "F9", ctrlKey: true, altKey: true, shiftKey: true });
  const caller: Automation = {
    ...stored,
    id: "caller",
    name: "Caller",
    triggers: [{ kind: "hotkey", binding: HOTKEY }],
  };
  const armedFile = JSON.stringify({
    version: 1,
    automations: [{ ...caller, triggersEnabled: true }],
  });

  /** The library as the backend returns it after the import. */
  async function importArmed(library: Automation[]): Promise<Automation> {
    useAppStore.setState(automationLibraryState(library));
    vi.mocked(listAutomations).mockImplementation(() =>
      Promise.resolve([...library, ...vi.mocked(importAutomation).mock.calls.map(([a]) => a)])
    );
    const result = await useAppStore.getState().importAutomations(armedFile);
    return result.automations[0];
  }

  it("cannot fire before the user turns it on", async () => {
    const imported = await importArmed([]);
    expect(imported.triggersEnabled).toBe(false);
    const library = useAppStore.getState().automations;
    expect(library.map((a) => a.id)).toEqual([imported.id]);
    expect(matchHotkeyAutomation(press(), library)).toBeNull();

    // Turned on by the user, it answers its key.
    const on = library.map((a) => ({ ...a, triggersEnabled: true }));
    expect(matchHotkeyAutomation(press(), on)).toBe(imported.id);
  });

  it("leaves the key to the automation already bound to it", async () => {
    const imported = await importArmed([caller]);
    expect(imported.name).toBe("Caller (imported)");
    expect(matchHotkeyAutomation(press(), useAppStore.getState().automations)).toBe("caller");
  });
});

describe("importAutomations: folders (#7987)", () => {
  const file = JSON.stringify({
    version: 1,
    folders: [["Deploy"], ["Deploy", "Prod"], ["Empty"]],
    automations: [{ name: "Ship", steps: [], folderPath: ["Deploy", "Prod"] }],
  });
  const deploy = { id: "f-deploy", name: "Deploy", parentId: null, isExpanded: false };

  it("stores the merged folder list before the automations, which go into them", async () => {
    useAppStore.setState({ automationFolders: [deploy] });
    const order: string[] = [];
    vi.mocked(saveAutomationFolders).mockImplementation(() => {
      order.push("folders");
      return Promise.resolve();
    });
    vi.mocked(importAutomation).mockImplementation((a) => {
      order.push(a.name);
      return Promise.resolve(a);
    });
    const result = await useAppStore.getState().importAutomations(file);
    expect(order).toEqual(["folders", "Ship"]);
    const [folders] = vi.mocked(saveAutomationFolders).mock.calls[0];
    expect(folders.map((f) => f.name)).toEqual(["Deploy", "Prod", "Empty"]);
    expect(folders[0]).toBe(deploy);
    const prod = folders.find((f) => f.name === "Prod")!;
    expect(prod.parentId).toBe("f-deploy");
    expect(result.automations[0].folderId).toBe(prod.id);
    expect(result.entries[0].folder).toBe("Deploy / Prod");
  });

  it("stores no folders when every one exists, and imports nothing when they fail", async () => {
    await expect(useAppStore.getState().importAutomations(macroFile("A"))).resolves.toBeTruthy();
    expect(saveAutomationFolders).not.toHaveBeenCalled();
    vi.mocked(saveAutomationFolders).mockRejectedValueOnce(new Error("disk full"));
    await expect(useAppStore.getState().importAutomations(file)).rejects.toThrow(
      "The folders could not be created (disk full). Imported 0."
    );
    expect(vi.mocked(importAutomation).mock.calls.map(([a]) => a.name)).toEqual(["A"]);
  });
});
