import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { KeyboardSettings } from "./KeyboardSettings";
import {
  clearOverrides,
  getDefaultBindings,
  getEffectiveCombo,
  isActionCustomized,
  setOverride,
} from "@/services/keybindings";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";

const toastInfo = vi.hoisted(() => vi.fn());

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: toastInfo } };
});

vi.mock("@/utils/cheatSheetPdf", () => ({
  exportCheatSheet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyboardSettings />
      </TooltipProvider>
    );
  });
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

setupSettingsRegion();

describe("KeyboardSettings polish (#5561)", () => {
  beforeEach(() => {
    clearOverrides();
    toastInfo.mockClear();
    seedSettings({ editorShortcutDelegation: undefined });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
  });

  it("explains the rows' state once and tags only changed rows Changed (#6698, #8985)", async () => {
    setOverride("toggle-sidebar", { key: "F9" });
    await render();
    const legend = byTestId("keyboard-settings-legend")?.textContent ?? "";
    expect(legend).toContain("Rows marked Changed");
    expect(legend).toContain("uses its default");
    expect(byTestId("keybinding-changed-toggle-sidebar")?.textContent).toBe("Changed");
    // An unchanged row stays quiet: no Changed, no Default (#6561).
    expect(byTestId("keybinding-changed-open-settings")).toBeNull();
    expect(byTestId("keybinding-row-open-settings")?.textContent).not.toContain("Default");
  });

  it("labels the clear action instead of a bare x (#6698)", async () => {
    await render();
    const clear = byTestId("keybinding-unbind-open-settings");
    expect(clear?.textContent?.trim()).toBe("Clear");
    expect(clear?.getAttribute("aria-label")).toBe("Clear shortcut for Open settings");
  });

  it("shows its two toggles as the settings pages' inline rows (#6153)", async () => {
    await render();
    for (const [toggle, label] of [
      ["keyboard-settings-passthrough", "Pass through shell keys when terminal is focused"],
      ["keyboard-settings-editor-delegation", "Let editor tabs handle their own editing shortcuts"],
    ]) {
      const row = byTestId(toggle)?.closest(".settings-form__field");
      expect(row?.classList.contains("settings-form__field--inline"), toggle).toBe(true);
      expect(row?.querySelector(".settings-form__label")?.textContent).toContain(label);
      expect(row?.querySelector(".settings-form__hint")?.textContent).not.toBe("");
      // The toggle sits at the row's end, in its control column.
      expect(
        row?.querySelector(`.settings-form__field-control [data-testid="${toggle}"]`)
      ).not.toBeNull();
    }
    expect(container.querySelector(".keyboard-settings__passthrough")).toBeNull();
  });

  it("shows no reset button on a row that is at its default", async () => {
    await render();
    expect(byTestId("keybinding-row-toggle-sidebar")).not.toBeNull();
    expect(byTestId("keybinding-reset-toggle-sidebar")).toBeNull();
    // No default row in the whole table offers a reset.
    expect(container.querySelector('[data-testid^="keybinding-reset-"]')).toBeNull();
  });

  it("shows the reset button once a binding differs from its default", async () => {
    await render();
    await act(async () => {
      byTestId("keybinding-unbind-toggle-sidebar")!.click();
    });
    expect(byTestId("keybinding-reset-toggle-sidebar")).not.toBeNull();
    await act(async () => {
      byTestId("keybinding-reset-toggle-sidebar")!.click();
    });
    expect(byTestId("keybinding-reset-toggle-sidebar")).toBeNull();
  });

  it("confirms a one-click clear with an undo toast that restores the shortcut", async () => {
    await render();
    const before = getEffectiveCombo("toggle-sidebar");
    await act(async () => {
      byTestId("keybinding-unbind-toggle-sidebar")!.click();
    });
    expect(toastInfo).toHaveBeenCalledTimes(1);
    const [message, opts] = toastInfo.mock.calls[0];
    expect(message).toBe("Shortcut for Toggle sidebar cleared");
    expect(opts.testId).toBe("keybinding-unbind-toast");
    expect(opts.action.label).toBe("Undo");

    await act(async () => {
      opts.action.onClick();
    });
    expect(getEffectiveCombo("toggle-sidebar")).toEqual(before);
    expect(byTestId("keybinding-binding-toggle-sidebar")!.textContent).not.toBe("Not set");
  });

  it("offers Undo after Reset to default, which brings the custom chord back (#9141)", async () => {
    const chord = [
      { key: "k", ctrl: true },
      { key: "s", ctrl: true },
    ];
    setOverride("toggle-sidebar", chord);
    await render();
    const custom = getEffectiveCombo("toggle-sidebar");
    await act(async () => {
      byTestId("keybinding-reset-toggle-sidebar")!.click();
    });
    expect(isActionCustomized("toggle-sidebar")).toBe(false);
    expect(toastInfo).toHaveBeenCalledTimes(1);
    const [message, opts] = toastInfo.mock.calls[0];
    expect(message).toMatch(/^Toggle sidebar shortcut reset to /);
    expect(opts.testId).toBe("keybinding-reset-toast");
    expect(opts.action.label).toBe("Undo");

    await act(async () => {
      opts.action.onClick();
    });
    expect(getEffectiveCombo("toggle-sidebar")).toEqual(custom);
    expect(isActionCustomized("toggle-sidebar")).toBe(true);
    expect(byTestId("keybinding-reset-toggle-sidebar")).not.toBeNull();
  });

  it("returns focus to the row's binding after Reset to default (#9141)", async () => {
    setOverride("toggle-sidebar", { key: "F9" });
    await render();
    const reset = byTestId("keybinding-reset-toggle-sidebar")!;
    reset.focus();
    await act(async () => {
      reset.click();
    });
    expect(byTestId("keybinding-reset-toggle-sidebar")).toBeNull();
    expect(document.activeElement).toBe(byTestId("keybinding-binding-toggle-sidebar"));
  });

  it("speaks a Reset to default once, through the toast (#9141, #9025)", async () => {
    setOverride("toggle-sidebar", { key: "F9" });
    await render();
    await act(async () => {
      byTestId("keybinding-reset-toggle-sidebar")!.click();
    });
    expect(toastInfo).toHaveBeenCalledTimes(1);
    // The toast is the live region; the polite region stays silent.
    expect(byTestId("keyboard-settings-announcement")!.textContent).toBe("");
  });

  it("speaks a Clear once, through the toast (#9173, #9025)", async () => {
    setOverride("toggle-sidebar", { key: "F9" });
    await render();
    await act(async () => {
      byTestId("keybinding-unbind-toggle-sidebar")!.click();
    });
    expect(toastInfo).toHaveBeenCalledTimes(1);
    // The toast is the live region; the polite region stays silent.
    expect(byTestId("keyboard-settings-announcement")!.textContent).toBe("");
  });

  it("names the two shortcut-help rows by what they do", async () => {
    await render();
    const label = (action: string) => byTestId(`keybinding-label-${action}`)?.textContent;
    const cell = (action: string) => byTestId(`keybinding-action-${action}`)?.textContent;
    // #6549: one action, one name; the sub-line says where each key works.
    expect(label("show-shortcuts")).toBe("Show keyboard shortcuts");
    expect(label("show-shortcuts-outside-terminal")).toBe("Show keyboard shortcuts");
    expect(byTestId("keybinding-pair-note-show-shortcuts")?.textContent).toBe(
      "Also works in a focused terminal"
    );
    expect(byTestId("keybinding-scope-hint-show-shortcuts-outside-terminal")?.textContent).toBe(
      "Not in a focused terminal"
    );
    expect(byTestId("keybinding-scope-note-show-shortcuts")).toBeNull();
    expect(cell("show-shortcuts")).not.toBe(cell("show-shortcuts-outside-terminal"));
  });

  it("joins the two rows of a pair and keeps them together (#6549)", async () => {
    await render();
    const row = (action: string) => byTestId(`keybinding-row-${action}`)!;
    expect(row("focus-next-region").nextElementSibling).toBe(row("focus-next-region-anywhere"));
    expect(row("focus-prev-region").nextElementSibling).toBe(row("focus-prev-region-anywhere"));
    expect(row("focus-next-region").classList).toContain("keyboard-settings__row--pair-lead");
    expect(row("show-shortcuts").classList).toContain("keyboard-settings__row--pair-lead");
    expect(row("show-shortcuts-outside-terminal").classList).not.toContain(
      "keyboard-settings__row--pair-lead"
    );
    expect(row("toggle-sidebar").classList).not.toContain("keyboard-settings__row--pair-lead");
  });
});

describe("isActionCustomized", () => {
  afterEach(() => clearOverrides());

  it("is false without an override", () => {
    clearOverrides();
    expect(isActionCustomized("toggle-sidebar")).toBe(false);
  });

  it("is false for an override that equals the platform default", () => {
    const def = getDefaultBindings().find((b) => b.action === "toggle-sidebar")!;
    const combo = getEffectiveCombo("toggle-sidebar") ?? def.winLinuxDefault;
    setOverride("toggle-sidebar", combo);
    expect(isActionCustomized("toggle-sidebar")).toBe(false);
  });

  it("is true for a different combo", () => {
    setOverride("toggle-sidebar", { key: "F9" });
    expect(isActionCustomized("toggle-sidebar")).toBe(true);
  });
});
