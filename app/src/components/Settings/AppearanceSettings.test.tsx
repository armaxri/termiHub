import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { resolveAgainst } from "@/test/settingsUpdate";
import { createRoot, Root } from "react-dom/client";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { saveExportFile } from "@/services/api";
import { AppSettings } from "@/types/connection";
import type { ThemeDefinition } from "@/themes/types";
import { useAppStore } from "@/store/appStore";
import type { ToastOptions } from "@/components/ui";
import { UNDO_WINDOW_MS } from "@/utils/undoableDelete";
import { THEME_EXPORT_EMPTY_HINT } from "./ThemeFileTransferField";
import { AppearanceSettings } from "./AppearanceSettings";
import type { SettingsUpdate } from "./GeneralSettings";
import { INTERFACE_ZOOM_ANCHOR } from "./settingsAnchors";
import { accessibleName } from "@/test/accessibleRoles";

const toastSuccess = vi.fn();
const toastInfo = vi.fn();
const toastError = vi.fn();

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@/services/api", async (orig) => ({
  ...(await orig<typeof import("@/services/api")>()),
  saveExportFile: vi.fn(),
}));

// Keep the real theme helpers (createCustomTheme, resolve, encode, IO) but stub
// the applyTheme/previewTheme side effects so the tests don't mutate global CSS.
vi.mock("@/themes", async (orig) => ({
  ...(await orig<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  previewTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/components/ui", async (orig) => ({
  ...(await orig<typeof import("@/components/ui")>()),
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    info: (...a: unknown[]) => toastInfo(...a),
    error: (...a: unknown[]) => toastError(...a),
    failure: (f: ToastFailure) => failureTo(toastError, f),
    loading: vi.fn(),
  },
}));

const mockedSave = vi.mocked(save);
const mockedOpen = vi.mocked(open);
const mockedWriteTextFile = vi.mocked(writeTextFile);
const mockedReadTextFile = vi.mocked(readTextFile);
const mockedSaveExportFile = vi.mocked(saveExportFile);

/** Flush pending microtasks so async dialog handlers settle. */
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** A minimal but valid custom theme for option/select tests. */
function customTheme(id: string, name: string): ThemeDefinition {
  return {
    id,
    name,
    colorScheme: "dark",
    baseTheme: "dark",
    colors: {} as ThemeDefinition["colors"],
  };
}

let container: HTMLDivElement;
let root: Root;

const defaultSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

function renderWith(settings: AppSettings, visibleFields?: Set<string>, onChange = vi.fn()) {
  act(() => {
    root.render(
      <AppearanceSettings
        settings={settings}
        onChange={resolveAgainst(settings, onChange)}
        visibleFields={visibleFields}
      />
    );
  });
  return onChange;
}

/**
 * Press the Undo of the last info toast with the store's settings writer
 * stubbed, and return what it would save over `latest` (the settings as they
 * stand when Undo is pressed).
 */
function undoAgainst(latest: AppSettings): AppSettings {
  let saved: AppSettings | undefined;
  const original = useAppStore.getState().updateSettingsWith;
  useAppStore.setState({
    updateSettingsWith: (update: (s: AppSettings) => AppSettings) => {
      saved = update(latest);
      return Promise.resolve();
    },
  } as never);
  try {
    const opts = toastInfo.mock.lastCall![1] as ToastOptions;
    act(() => opts.action!.onClick());
  } finally {
    useAppStore.setState({ updateSettingsWith: original } as never);
  }
  if (!saved) throw new Error("Undo saved nothing");
  return saved;
}

/** Drive a controlled input the way a real keystroke would. */
function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Type `value` and leave the field, which commits a number setting (#7136). */
function commitValue(el: HTMLInputElement, value: string) {
  act(() => el.focus());
  setValue(el, value);
  act(() => el.blur());
}

function fieldInput(label: string): HTMLInputElement {
  const el = Array.from(container.querySelectorAll(".settings-form__label")).find(
    (l) => l.textContent === label
  );
  return el?.closest(".settings-form__field")?.querySelector("input") as HTMLInputElement;
}

describe("AppearanceSettings — numeric fields", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders font size and line height as shared numeric spinbuttons (#1453, #8408)", () => {
    renderWith(defaultSettings);
    expect(fieldInput("Font size").classList.contains("ui-input")).toBe(true);
    expect(fieldInput("Font size").getAttribute("role")).toBe("spinbutton");
    expect(fieldInput("Font size").inputMode).toBe("numeric");
    expect(fieldInput("Line height").classList.contains("ui-input")).toBe(true);
    expect(fieldInput("Line height").getAttribute("role")).toBe("spinbutton");
    expect(fieldInput("Line height").inputMode).toBe("decimal");
  });

  it("shows the effective default as full-contrast field text when unset (#5632)", () => {
    renderWith(defaultSettings);
    // The value in effect is real text, not placeholder grey, and the
    // line height is formatted like its hint ("1.0").
    expect(fieldInput("Font size").value).toBe("14");
    expect(fieldInput("Font size").placeholder).toBe("");
    expect(fieldInput("Line height").value).toBe("1.0");
  });

  it("puts the Default tag on the label row, not beside the control (#5632)", () => {
    renderWith(defaultSettings);
    const tag = container.querySelector('[data-testid="settings-font-size-default"]');
    expect(tag?.textContent).toBe("Default");
    expect(tag?.closest(".settings-form__label-row")).not.toBeNull();
    expect(tag?.tagName).toBe("SPAN");
    expect(container.querySelector('[data-testid="settings-line-height-default"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="settings-font-size-reset"]')).toBeNull();
  });

  it("treats a stored value equal to the default as the default (#5632)", () => {
    renderWith({ ...defaultSettings, fontSize: 14 });
    expect(container.querySelector('[data-testid="settings-font-size-default"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="settings-font-size-reset"]')).toBeNull();
  });

  it("typing the default value back stores unset, so the default is followed (#5632)", () => {
    const onChange = renderWith({ ...defaultSettings, fontSize: 18 });
    commitValue(fieldInput("Font size"), "14");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fontSize: undefined }));
  });

  it("offers an explicit Reset to default button on the label row when overridden (#5632)", () => {
    renderWith({ ...defaultSettings, fontSize: 18 });
    const reset = container.querySelector('[data-testid="settings-font-size-reset"]');
    expect(reset?.tagName).toBe("BUTTON");
    expect(reset?.textContent).toContain("Reset to default");
    expect(reset?.closest(".settings-form__label-row")).not.toBeNull();
  });

  it("resets a set font size back to the default (#5554)", () => {
    const onChange = renderWith({ ...defaultSettings, fontSize: 18 });
    expect(container.querySelector('[data-testid="settings-font-size-default"]')).toBeNull();
    const reset = container.querySelector(
      '[data-testid="settings-font-size-reset"]'
    ) as HTMLButtonElement;
    expect(reset.getAttribute("aria-label")).toBe("Reset font size to the default (14)");
    act(() => reset.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ fontSize: undefined }));
  });

  it("reflects the configured font size and line height", () => {
    renderWith({ ...defaultSettings, fontSize: 18, lineHeight: 1.4 });
    expect(fieldInput("Font size").value).toBe("18");
    expect(fieldInput("Line height").value).toBe("1.4");
  });

  it("editing the font size emits the parsed number (#1453)", () => {
    const onChange = renderWith(defaultSettings);
    commitValue(fieldInput("Font size"), "20");
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ fontSize: 20 }));
  });

  it("editing the line height emits the parsed float (#1453)", () => {
    const onChange = renderWith(defaultSettings);
    commitValue(fieldInput("Line height"), "1.2");
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ lineHeight: 1.2 }));
  });

  it("clearing the font size emits undefined instead of coercing (#1453)", () => {
    const onChange = renderWith({ ...defaultSettings, fontSize: 16 });
    commitValue(fieldInput("Font size"), "");
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ fontSize: undefined }));
  });

  it("clearing the line height emits undefined instead of coercing (#1453)", () => {
    const onChange = renderWith({ ...defaultSettings, lineHeight: 1.5 });
    commitValue(fieldInput("Line height"), "");
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ lineHeight: undefined }));
  });

  it("shows an inline error for an out-of-range font size and does not save it (#7136)", () => {
    const onChange = renderWith(defaultSettings);
    const input = fieldInput("Font size");
    act(() => input.focus());
    setValue(input, "200");
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const field = input.closest(".settings-form__field");
    expect(field?.querySelector('[data-testid="settings-field-error"]')?.textContent).toBe(
      "Enter a whole number from 8 to 32"
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    act(() => input.blur());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not save a fractional font size (#7136)", () => {
    const onChange = renderWith(defaultSettings);
    commitValue(fieldInput("Font size"), "14.5");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the line height at xterm's minimum of 1.0 (#7136)", () => {
    const onChange = renderWith(defaultSettings);
    expect(fieldInput("Line height").getAttribute("aria-valuemin")).toBe("1");
    commitValue(fieldInput("Line height"), "0.8");
    expect(onChange).not.toHaveBeenCalled();
  });
});

/** Query a testid from the container or any Radix portal on document.body. */
function byId<T extends Element = HTMLElement>(testid: string): T {
  return document.querySelector(`[data-testid="${testid}"]`) as T;
}

describe("AppearanceSettings — custom themes", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    toastSuccess.mockClear();
    toastInfo.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("hides Edit and Delete when no custom theme is selected (#5561)", () => {
    renderWith({ ...defaultSettings, theme: "dark" });
    expect(byId("appearance-theme-custom-actions")).toBeNull();
    expect(byId("appearance-theme-edit")).toBeNull();
    expect(byId("appearance-theme-delete")).toBeNull();
    expect((byId("appearance-theme-new") as HTMLButtonElement).disabled).toBe(false);
    expect((byId("appearance-theme-import") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows enabled Edit, Export and Delete for a custom theme", () => {
    renderWith({
      ...defaultSettings,
      theme: "custom:t1",
      customThemes: [customTheme("t1", "Ocean")],
    });
    expect(byId("appearance-theme-custom-actions")?.getAttribute("aria-label")).toBe(
      "Custom theme Ocean"
    );
    expect((byId("appearance-theme-edit") as HTMLButtonElement).disabled).toBe(false);
    expect((byId("appearance-theme-export") as HTMLButtonElement).disabled).toBe(false);
    expect((byId("appearance-theme-delete") as HTMLButtonElement).disabled).toBe(false);
  });

  it("offers New theme…, Edit… and Delete in the Custom themes row's actions (#9434)", () => {
    renderWith({
      ...defaultSettings,
      theme: "custom:t1",
      customThemes: [customTheme("t1", "Ocean")],
    });
    const group = container.querySelector('[role="group"][aria-label="Custom themes"]');
    expect(group?.classList.contains("settings-form__field-actions")).toBe(true);
    // New and Edit open the theme editor, so their labels end in an ellipsis.
    expect([...group!.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "New theme…",
      "Edit…",
      "Delete",
    ]);
  });

  // #10291: the local TooltipProvider sat between SettingsField and the Select,
  // so the derived aria-label never reached the combobox trigger.
  it("names the theme select's combobox trigger from its Theme label (#10291)", () => {
    renderWith(defaultSettings);
    const trigger = byId("appearance-theme-select")!;
    expect(trigger.getAttribute("role")).toBe("combobox");
    expect(accessibleName(trigger)).toBe("Theme");
  });

  it("hides the custom theme rows when a search matches only the Theme field (#9434)", () => {
    renderWith(defaultSettings, new Set(["theme"]));
    expect(byId("appearance-theme-select")).not.toBeNull();
    expect(byId("appearance-theme-new")).toBeNull();
    expect(byId("appearance-theme-import")).toBeNull();
  });

  it("opens the theme editor when New theme is clicked", () => {
    renderWith(defaultSettings);
    act(() => (byId("appearance-theme-new") as HTMLButtonElement).click());
    expect(byId("theme-editor")).toBeTruthy();
  });

  it("deletes the active custom theme and falls back to dark", () => {
    const onChange = renderWith({
      ...defaultSettings,
      theme: "custom:t1",
      customThemes: [customTheme("t1", "Ocean")],
    });
    act(() => (byId("appearance-theme-delete") as HTMLButtonElement).click());
    // The delete confirms first (#5158).
    act(() => (byId("confirm-delete-confirm") as HTMLButtonElement).click());
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ theme: "dark", customThemes: [] })
    );
    expect(toastInfo).toHaveBeenCalled();
  });

  it("creates and selects a new custom theme end to end", () => {
    const onChange = renderWith(defaultSettings);
    act(() => (byId("appearance-theme-new") as HTMLButtonElement).click());
    setValue(byId<HTMLInputElement>("theme-editor-name"), "Sunset");
    act(() => (byId("theme-editor-save") as HTMLButtonElement).click());

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as AppSettings;
    expect(next.customThemes).toHaveLength(1);
    expect(next.customThemes![0].name).toBe("Sunset");
    expect(next.theme).toBe(`custom:${next.customThemes![0].id}`);
    // The new theme is applied at once; that is the feedback (#5859).
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe("AppearanceSettings — theme import/export (#1880)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    toastSuccess.mockReset();
    toastInfo.mockReset();
    toastError.mockReset();
    mockedSave.mockReset();
    mockedOpen.mockReset();
    mockedWriteTextFile.mockReset();
    mockedReadTextFile.mockReset();
    mockedSaveExportFile.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const withOcean: AppSettings = {
    ...defaultSettings,
    theme: "custom:t1",
    customThemes: [customTheme("t1", "Ocean")],
  };

  const withThree: AppSettings = {
    ...defaultSettings,
    theme: "custom:t2",
    customThemes: [
      customTheme("t1", "Ocean"),
      customTheme("t2", "Forest"),
      customTheme("t3", "Dusk"),
    ],
  };

  /** Whether the export picker's row for `id` is ticked. */
  const ticked = (id: string) =>
    byId(`theme-export-picker-check-${id}`)?.getAttribute("aria-checked") === "true";

  async function exportPicked(settings: AppSettings, untick: string[] = [], tick: string[] = []) {
    renderWith(settings);
    act(() => (byId("appearance-theme-export") as HTMLButtonElement).click());
    await flush();
    for (const id of [...untick, ...tick]) {
      act(() => (byId(`theme-export-picker-check-${id}`) as HTMLButtonElement).click());
    }
    act(() => (byId("theme-export-submit") as HTMLButtonElement).click());
    await flush();
  }

  it("turns Export off with the reason only while there is no custom theme (#9198)", () => {
    renderWith({ ...defaultSettings, theme: "dark", customThemes: [] });
    const exportBtn = () => byId("appearance-theme-export") as HTMLButtonElement;
    expect(exportBtn().disabled).toBe(true);
    const reason = byId("appearance-theme-export-empty")!;
    expect(reason.textContent).toBe(THEME_EXPORT_EMPTY_HINT);
    expect(THEME_EXPORT_EMPTY_HINT).toBe("No custom themes yet.");
    expect(exportBtn().getAttribute("aria-describedby")).toBe(reason.id);
    // Import is always available.
    expect((byId("appearance-theme-import") as HTMLButtonElement).disabled).toBe(false);

    // A built-in theme in use no longer turns Export off while custom themes exist.
    act(() =>
      root.render(
        <AppearanceSettings settings={{ ...withOcean, theme: "dark" }} onChange={vi.fn()} />
      )
    );
    expect(exportBtn().disabled).toBe(false);
    expect(byId("appearance-theme-export-empty")).toBeNull();
  });

  it("opens the shared picker over every custom theme, the one in use ticked (#9198)", async () => {
    renderWith(withThree);
    act(() => (byId("appearance-theme-export") as HTMLButtonElement).click());
    await flush();
    expect(byId("theme-export-title")?.textContent).toBe("Export themes");
    expect(ticked("t1")).toBe(false);
    expect(ticked("t2")).toBe(true);
    expect(ticked("t3")).toBe(false);
    expect(byId("theme-export-picker-row-t2")?.textContent).toContain("In use");
    // The picker opens; nothing is saved before Export.
    expect(mockedSave).not.toHaveBeenCalled();
  });

  it("ticks every custom theme when a built-in theme is in use (#9198)", async () => {
    renderWith({ ...withThree, theme: "dark" });
    act(() => (byId("appearance-theme-export") as HTMLButtonElement).click());
    await flush();
    expect(["t1", "t2", "t3"].map(ticked)).toEqual([true, true, true]);
  });

  it("serializes the selected theme and saves it atomically to the chosen file", async () => {
    mockedSave.mockResolvedValue("/tmp/ocean.json");
    mockedSaveExportFile.mockResolvedValue(undefined);
    await exportPicked(withOcean);

    // #7687: the backend saves it atomically; the webview never truncates it.
    expect(mockedWriteTextFile).not.toHaveBeenCalled();
    expect(mockedSaveExportFile).toHaveBeenCalledTimes(1);
    const [path, contents, options] = mockedSaveExportFile.mock.calls[0];
    expect(path).toBe("/tmp/ocean.json");
    expect(options).toEqual({ private: false });
    const parsed = JSON.parse(contents) as Record<string, unknown>;
    expect(parsed.$schema).toBe("termihub-theme-v1");
    expect(parsed.name).toBe("Ocean");
    // The shared saved-file toast names the theme and the file (#10200).
    expect(toastSuccess).toHaveBeenCalledWith(
      "Exported the theme “Ocean” to “ocean.json”",
      expect.objectContaining({ description: "/tmp/ocean.json", testId: "theme-export-saved" })
    );
  });

  it("exports a theme that is not in use without switching to it (#9198)", async () => {
    mockedSave.mockResolvedValue("/tmp/dusk.json");
    mockedSaveExportFile.mockResolvedValue(undefined);
    const onChange = vi.fn();
    renderWith(withThree, undefined, onChange);
    act(() => (byId("appearance-theme-export") as HTMLButtonElement).click());
    await flush();
    act(() => (byId("theme-export-picker-check-t2") as HTMLButtonElement).click());
    act(() => (byId("theme-export-picker-check-t3") as HTMLButtonElement).click());
    act(() => (byId("theme-export-submit") as HTMLButtonElement).click());
    await flush();

    expect(mockedSave.mock.calls[0][0]).toMatchObject({ defaultPath: "dusk.json" });
    const parsed = JSON.parse(mockedSaveExportFile.mock.calls[0][1]) as Record<string, unknown>;
    expect(parsed.name).toBe("Dusk");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("writes several picked themes into one file with a themes list (#9198)", async () => {
    mockedSave.mockResolvedValue("/tmp/themes.json");
    mockedSaveExportFile.mockResolvedValue(undefined);
    await exportPicked(withThree, [], ["t1"]);

    expect(mockedSave.mock.calls[0][0]).toMatchObject({
      title: "Export themes",
      defaultPath: "termihub-themes.json",
    });
    const parsed = JSON.parse(mockedSaveExportFile.mock.calls[0][1]) as {
      $schema: string;
      themes: { name: string }[];
    };
    expect(parsed.$schema).toBe("termihub-themes-v1");
    expect(parsed.themes.map((t) => t.name)).toEqual(["Ocean", "Forest"]);
    expect(toastSuccess).toHaveBeenCalledWith(
      "Exported 2 themes to “themes.json”",
      expect.objectContaining({ description: "/tmp/themes.json" })
    );
  });

  it("does nothing when the export dialog is cancelled", async () => {
    mockedSave.mockResolvedValue(null);
    await exportPicked(withOcean);

    expect(mockedSaveExportFile).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("imports every theme of a several-theme file and applies the first (#9198)", async () => {
    mockedOpen.mockResolvedValue("/tmp/themes.json");
    mockedReadTextFile.mockResolvedValue(
      JSON.stringify({
        $schema: "termihub-themes-v1",
        themes: [
          { name: "Ocean", baseTheme: "dark", colors: {} },
          { name: "Sand", baseTheme: "light", colors: {} },
        ],
      })
    );
    const before: AppSettings = { ...withOcean, theme: "light" };
    const onChange = renderWith(before);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();

    const next = onChange.mock.calls[0][0] as AppSettings;
    expect(next.customThemes!.map((t) => t.name)).toEqual(["Ocean", "Ocean (2)", "Sand"]);
    expect(next.theme).toBe(`custom:${next.customThemes![1].id}`);
    const [message] = toastInfo.mock.calls[0] as [string, ToastOptions];
    expect(message).toBe("2 themes imported, “Ocean (2)” applied");

    const saved = undoAgainst(next);
    expect(saved.customThemes!.map((t) => t.id)).toEqual(["t1"]);
    expect(saved.theme).toBe("light");
  });

  it("validates a file, adds and selects it, and de-dupes a colliding name", async () => {
    mockedOpen.mockResolvedValue("/tmp/import.json");
    mockedReadTextFile.mockResolvedValue(
      JSON.stringify({ name: "Ocean", baseTheme: "dark", colors: { bgPrimary: "#010203" } })
    );
    const onChange = renderWith(withOcean);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as AppSettings;
    expect(next.customThemes).toHaveLength(2);
    const imported = next.customThemes![1];
    expect(imported.name).toBe("Ocean (2)"); // de-duped against the existing "Ocean"
    expect(imported.colors.bgPrimary).toBe("#010203");
    expect(next.theme).toBe(`custom:${imported.id}`);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("merges an import into the settings as they stand after the file read (#10217)", async () => {
    mockedOpen.mockResolvedValue("/tmp/import.json");
    mockedReadTextFile.mockResolvedValue(JSON.stringify({ name: "Sand", baseTheme: "light" }));
    const updates: SettingsUpdate[] = [];
    act(() => {
      root.render(
        <AppearanceSettings settings={withOcean} onChange={(u) => void updates.push(u)} />
      );
    });

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();

    // An edit made while the file dialog was open: a newer theme and a font size.
    const latest: AppSettings = {
      ...withOcean,
      fontSize: 17,
      customThemes: [customTheme("t1", "Ocean"), customTheme("t9", "Sand")],
    };
    expect(updates).toHaveLength(1);
    const update = updates[0];
    expect(typeof update).toBe("function");
    const next = (update as (prev: AppSettings) => AppSettings)(latest);
    expect(next.fontSize).toBe(17);
    expect(next.customThemes!.map((t) => t.name)).toEqual(["Ocean", "Sand", "Sand (2)"]);
    expect(next.theme).toBe(`custom:${next.customThemes![2].id}`);

    // Undo re-selects the theme that was in use when the import was applied.
    const saved = undoAgainst(next);
    expect(saved.customThemes!.map((t) => t.id)).toEqual(["t1", "t9"]);
    expect(saved.theme).toBe("custom:t1");
    expect(saved.fontSize).toBe(17);
  });

  it("offers the standard Undo after an import (#8989)", async () => {
    mockedOpen.mockResolvedValue("/tmp/import.json");
    mockedReadTextFile.mockResolvedValue(JSON.stringify({ name: "Ocean", baseTheme: "dark" }));
    renderWith(defaultSettings);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();

    expect(toastInfo).toHaveBeenCalledTimes(1);
    const [message, opts] = toastInfo.mock.calls[0] as [string, ToastOptions];
    expect(message).toBe("Theme “Ocean” imported and applied");
    expect(opts.description).toBeUndefined();
    expect(opts.duration).toBe(UNDO_WINDOW_MS);
    expect(opts.testId).toBe("theme-import-undo-toast");
    expect(opts.action?.label).toBe("Undo");
  });

  it("Undo removes the imported theme and re-selects the previous one (#8989)", async () => {
    mockedOpen.mockResolvedValue("/tmp/import.json");
    mockedReadTextFile.mockResolvedValue(JSON.stringify({ name: "Ocean", baseTheme: "dark" }));
    const before: AppSettings = {
      ...defaultSettings,
      theme: "light",
      customThemes: [customTheme("t0", "Forest")],
    };
    const onChange = renderWith(before);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();
    const afterImport = onChange.mock.calls[0][0] as AppSettings;
    expect(afterImport.customThemes).toHaveLength(2);

    const saved = undoAgainst({ ...afterImport, fontSize: 17 });
    expect(saved.customThemes!.map((t) => t.id)).toEqual(["t0"]);
    expect(saved.theme).toBe("light");
    // An unrelated edit made inside the undo window is kept.
    expect(saved.fontSize).toBe(17);
  });

  it("Undo after re-importing an existing theme keeps the one already there (#8989)", async () => {
    mockedOpen.mockResolvedValue("/tmp/ocean.json");
    mockedReadTextFile.mockResolvedValue(JSON.stringify({ name: "Ocean", baseTheme: "dark" }));
    const onChange = renderWith(withOcean);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();
    const afterImport = onChange.mock.calls[0][0] as AppSettings;
    expect(afterImport.customThemes!.map((t) => t.name)).toEqual(["Ocean", "Ocean (2)"]);

    const saved = undoAgainst(afterImport);
    expect(saved.customThemes).toEqual([customTheme("t1", "Ocean")]);
    expect(saved.theme).toBe("custom:t1");
  });

  it("Undo keeps a theme the user picked after the import (#8989)", async () => {
    mockedOpen.mockResolvedValue("/tmp/import.json");
    mockedReadTextFile.mockResolvedValue(JSON.stringify({ name: "Sea", baseTheme: "dark" }));
    const onChange = renderWith(withOcean);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();
    const afterImport = onChange.mock.calls[0][0] as AppSettings;

    const saved = undoAgainst({ ...afterImport, theme: "dark" });
    expect(saved.customThemes!.map((t) => t.name)).toEqual(["Ocean"]);
    expect(saved.theme).toBe("dark");
  });

  it("folds the fallback-colors note into the one Undo toast (#5859, #8989)", async () => {
    mockedOpen.mockResolvedValue("/tmp/import.json");
    mockedReadTextFile.mockResolvedValue(
      JSON.stringify({ name: "Ocean", baseTheme: "dark", colors: { bgPrimary: "" } })
    );
    renderWith(defaultSettings);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();

    expect(toastInfo).toHaveBeenCalledTimes(1);
    const [message, opts] = toastInfo.mock.calls[0] as [string, ToastOptions];
    expect(message).toBe("Theme “Ocean” imported and applied");
    expect(opts.description).toBe(
      "Some colors were invalid and fell back to the base theme's defaults."
    );
    expect(opts.action?.label).toBe("Undo");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("surfaces a recoverable error toast for a malformed file", async () => {
    mockedOpen.mockResolvedValue("/tmp/bad.json");
    mockedReadTextFile.mockResolvedValue("this is not json {");
    const onChange = renderWith(withOcean);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();

    expect(onChange).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(String(toastError.mock.calls[0][0])).toMatch(/^Couldn't import the theme — /);
  });

  it("does nothing when the import dialog is cancelled", async () => {
    mockedOpen.mockResolvedValue(null);
    const onChange = renderWith(withOcean);

    act(() => (byId("appearance-theme-import") as HTMLButtonElement).click());
    await flush();

    expect(mockedReadTextFile).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("AppearanceSettings — font family (#5561)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("stays empty at the default, with a short placeholder and a Default marker", () => {
    renderWith(defaultSettings);
    const input = fieldInput("Font family");
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("Default font chain");
    expect(byId("settings-font-family-default")?.textContent).toBe("Default");
    expect(
      byId("settings-font-family-default")?.closest(".settings-form__label-row")
    ).not.toBeNull();
    expect(byId("settings-font-family-reset")).toBeNull();
    // The hint stays one line; the full chain sits behind the "?" (#5843).
    const hint = input.closest(".settings-form__field")?.textContent ?? "";
    expect(hint).not.toContain("DejaVuSansM Nerd Font Mono");
    const help = byId("settings-font-family-help");
    expect(help?.getAttribute("aria-label")).toBe("More about font family");
    act(() => help?.click());
    expect(document.body.textContent).toContain("DejaVuSansM Nerd Font Mono");
    expect(hint).not.toContain("'");
  });

  it("stores a typed value and clears it back to the default with Reset", () => {
    const onChange = renderWith(defaultSettings);
    setValue(fieldInput("Font family"), "JetBrains Mono");
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ fontFamily: "JetBrains Mono" })
    );

    renderWith({ ...defaultSettings, fontFamily: "JetBrains Mono" }, undefined, onChange);
    expect(fieldInput("Font family").value).toBe("JetBrains Mono");
    expect(byId("settings-font-family-default")).toBeNull();
    act(() => byId("settings-font-family-reset")!.click());
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fontFamily: undefined }));
  });

  it("treats clearing the input as returning to the default", () => {
    const onChange = renderWith({ ...defaultSettings, fontFamily: "Hack" });
    setValue(fieldInput("Font family"), "");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fontFamily: undefined }));
  });
});

describe("AppearanceSettings — theme default marker (#7893)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("shows Default for the default theme", () => {
    renderWith(defaultSettings);
    expect(q("appearance-theme-select-default")?.textContent).toBe("Default");
  });

  it("resets a changed theme to unset", () => {
    const onChange = renderWith({ ...defaultSettings, theme: "light" });
    const reset = q("appearance-theme-select-reset")!;
    expect(reset.getAttribute("aria-label")).toBe("Reset theme to the default (Dark)");
    act(() => reset.click());
    expect(onChange.mock.calls[0][0].theme).toBeUndefined();
  });
});

describe("AppearanceSettings — wording and the Interface size link (#8720)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("says the theme colors the app and the terminal", () => {
    renderWith(defaultSettings);
    const label = Array.from(container.querySelectorAll(".settings-form__label")).find(
      (l) => l.textContent === "Theme"
    );
    const hint = label?.closest(".settings-form__field")?.querySelector(".settings-form__hint");
    expect(hint?.textContent).toBe("Colors of the app and the terminal.");
  });

  it("points to Interface size under Accessibility", () => {
    renderWith(defaultSettings);
    expect(q("settings-appearance-zoom-link-line")?.textContent).toContain(
      "Interface size is under Accessibility."
    );
    act(() => q("settings-appearance-zoom-link")!.click());
    expect(useAppStore.getState().pendingSettingsCategory).toBe("accessibility");
    expect(useAppStore.getState().pendingSettingsSection).toBe(INTERFACE_ZOOM_ANCHOR);
  });

  it("leaves the link out of a search's filtered view", () => {
    act(() => {
      root.render(
        <AppearanceSettings
          settings={defaultSettings}
          onChange={vi.fn()}
          visibleFields={new Set(["theme"])}
        />
      );
    });
    expect(q("settings-appearance-zoom-link-line")).toBeNull();
  });
});
