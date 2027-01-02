/**
 * The terminal Screen reader mode setting is surfaced under a dedicated,
 * discoverable Accessibility category (rather than buried in Terminal settings).
 * These tests pin that the toggle renders, reflects the value, drives onChange,
 * and that the registry files it under the accessibility category.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { resolveAgainst } from "@/test/settingsUpdate";
import { createRoot, Root } from "react-dom/client";
import { AppSettings } from "@/types/connection";
import { useState } from "react";
import { AccessibilitySettings } from "./AccessibilitySettings";
import { TerminalSettings } from "./TerminalSettings";
import { SETTINGS_REGISTRY, filterSettings } from "./settingsRegistry";
import { useAppStore } from "@/store/appStore";
import { applyTheme } from "@/themes/engine";
import { mockReducedMotion, type ReducedMotionMock } from "@/test/reducedMotion";

let container: HTMLDivElement;
let root: Root;

const defaultSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

function renderWith(settings: AppSettings, onChange = vi.fn()) {
  act(() => {
    root.render(
      <AccessibilitySettings settings={settings} onChange={resolveAgainst(settings, onChange)} />
    );
  });
  return onChange;
}

function screenReaderToggle(): HTMLElement | null {
  return container.querySelector('[data-testid="settings-screen-reader-mode"]');
}

describe("AccessibilitySettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("files screenReaderMode under the accessibility category", () => {
    const entry = SETTINGS_REGISTRY.find((s) => s.id === "screenReaderMode");
    expect(entry).toBeDefined();
    expect(entry!.category).toBe("accessibility");
  });

  it("renders the screen-reader toggle reflecting the current value", () => {
    renderWith({ ...defaultSettings, screenReaderMode: true });
    const toggle = screenReaderToggle();
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("true");
  });

  it("defaults the toggle off when the setting is unset", () => {
    renderWith(defaultSettings);
    expect(screenReaderToggle()!.getAttribute("aria-checked")).toBe("false");
  });

  it("emits screenReaderMode: true when toggled on", () => {
    const onChange = renderWith(defaultSettings);
    act(() => screenReaderToggle()!.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ screenReaderMode: true }));
  });

  it("hides the toggle when visibleFields excludes it", () => {
    act(() => {
      root.render(
        <AccessibilitySettings
          settings={defaultSettings}
          onChange={vi.fn()}
          visibleFields={new Set(["somethingElse"])}
        />
      );
    });
    expect(screenReaderToggle()).toBeNull();
  });

  describe("assistance controls beyond screen reader mode (#6550)", () => {
    const query = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    let motion: ReducedMotionMock | undefined;

    afterEach(() => {
      motion?.restore();
      motion = undefined;
    });

    function zoomInput(): HTMLInputElement {
      return query("settings-interface-zoom-input") as HTMLInputElement;
    }

    function setValue(el: HTMLInputElement, value: string) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      act(() => {
        setter.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }

    it("keeps screen reader mode first", () => {
      renderWith(defaultSettings);
      const headings = Array.from(container.querySelectorAll("h3, h2, h4")).map(
        (h) => h.textContent
      );
      expect(headings[0]).toBe("Accessibility");
      expect(headings).toEqual(expect.arrayContaining(["Motion", "Size", "Contrast"]));
    });

    it("shows Follow system by default and states the system's current value", () => {
      motion = mockReducedMotion(true);
      renderWith(defaultSettings);
      expect(query("settings-reduce-motion")!.textContent).toContain("Follow system");
      expect(query("settings-reduce-motion-hint")!.textContent).toContain("reduced motion");
    });

    it("reflects an explicit reduce-motion choice and resets it to the default", () => {
      const start: AppSettings = { ...defaultSettings, reduceMotion: "off" };
      const onChange = renderWith(start);
      expect(query("settings-reduce-motion")!.textContent).toContain("Off");
      act(() => query("settings-reduce-motion-reset")!.click());
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ reduceMotion: undefined }));
    });

    /** Open the Interface size "?" tip and return its text. */
    function zoomHelp(): string {
      act(() => query("settings-interface-zoom-help")!.click());
      return document.querySelector('[data-testid="settings-interface-zoom-help-content"]')!
        .textContent!;
    }

    it("keeps the Interface size hint to one line with the range (#10213)", () => {
      renderWith(defaultSettings);
      const hint = query("settings-interface-zoom-hint")!.textContent;
      expect(hint).toBe("Zoom for the whole window, from 50 to 300 %.");
    });

    it("tells the interface size keys from the terminal text size keys (#6754)", () => {
      renderWith(defaultSettings);
      const help = zoomHelp();
      expect(help).toMatch(/Shortcuts: \S+\+Shift\+= \/ \S+\+Shift\+- \/ \S+\+Shift\+0\./);
      expect(help).toContain("change only the focused terminal's text size");
    });

    it("says in the help which layouts have no natural interface size key (#6782, #10213)", () => {
      renderWith(defaultSettings);
      expect(query("settings-interface-zoom-hint")!.textContent).not.toContain("Swiss German");
      const help = zoomHelp();
      expect(help).toContain("Swiss German");
      expect(help).toContain("French AZERTY");
      expect(help).toContain("numpad");
    });

    it("shows the interface zoom as a percentage, 100 % when unset", () => {
      renderWith(defaultSettings);
      expect(zoomInput().value).toBe("100");
      renderWith({ ...defaultSettings, interfaceZoom: 1.25 });
      expect(zoomInput().value).toBe("125");
    });

    it("stores a typed zoom percentage as a factor and ignores partial entries", () => {
      const onChange = renderWith(defaultSettings);
      act(() => zoomInput().focus());
      setValue(zoomInput(), "1");
      expect(onChange).not.toHaveBeenCalled();
      setValue(zoomInput(), "150");
      act(() => zoomInput().blur());
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ interfaceZoom: 1.5 }));
    });

    it("shows an error for an out-of-range interface size instead of ignoring it (#7136)", () => {
      const onChange = renderWith(defaultSettings);
      act(() => zoomInput().focus());
      setValue(zoomInput(), "500");
      act(() =>
        zoomInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      );
      const field = zoomInput().closest(".settings-form__field");
      expect(field?.querySelector('[data-testid="settings-field-error"]')?.textContent).toBe(
        "Enter a whole number from 50 to 300"
      );
      act(() => zoomInput().blur());
      expect(onChange).not.toHaveBeenCalled();
      expect(zoomInput().value).toBe("100");
    });

    it("accepts a whole percentage between the spinner's steps (#7136)", () => {
      const onChange = renderWith(defaultSettings);
      act(() => zoomInput().focus());
      setValue(zoomInput(), "125");
      act(() => zoomInput().blur());
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ interfaceZoom: 1.25 }));
    });

    it("shows Stronger terminal contrast on and locked under a high-contrast theme (#6636)", () => {
      act(() => applyTheme("high-contrast-dark"));
      try {
        const onChange = renderWith({ ...defaultSettings, strongerTerminalContrast: false });
        const toggle = query("settings-stronger-terminal-contrast")!;
        expect(toggle.getAttribute("aria-checked")).toBe("true");
        expect(toggle.hasAttribute("disabled")).toBe(true);
        expect(query("settings-stronger-terminal-contrast-hint")!.textContent).toContain(
          "Always on with a high-contrast theme"
        );
        act(() => toggle.click());
        expect(onChange).not.toHaveBeenCalled();
      } finally {
        act(() => applyTheme("dark"));
      }
    });

    it("unlocks the toggle again when the theme switches away from high contrast", () => {
      act(() => applyTheme("high-contrast-light"));
      renderWith(defaultSettings);
      expect(query("settings-stronger-terminal-contrast")!.hasAttribute("disabled")).toBe(true);
      act(() => applyTheme("light"));
      const toggle = query("settings-stronger-terminal-contrast")!;
      expect(toggle.hasAttribute("disabled")).toBe(false);
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(query("settings-stronger-terminal-contrast-hint")!.textContent).toContain(
        "High-contrast themes always use 7:1"
      );
      act(() => applyTheme("dark"));
    });

    it("emits strongerTerminalContrast when toggled on", () => {
      const onChange = renderWith(defaultSettings);
      act(() => query("settings-stronger-terminal-contrast")!.click());
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ strongerTerminalContrast: true })
      );
    });

    it.each([
      ["settings-a11y-text-size-link", "appearance", "The terminal and editor font is 14 px"],
      ["settings-a11y-theme-link", "appearance", "contrast-checked"],
      ["settings-a11y-cursor-style-link", "terminal", "a block"],
    ])("links %s to the page that owns it", (testId, category, hintText) => {
      useAppStore.setState(useAppStore.getInitialState());
      renderWith({ ...defaultSettings, fontSize: 14 });
      expect(query(`${testId}-hint`)!.textContent).toContain(hintText);
      act(() => query(testId)!.click());
      expect(useAppStore.getState().pendingSettingsCategory).toBe(category);
    });

    it.each([
      ["reduce motion", "reduceMotion"],
      ["animation", "reduceMotion"],
      ["zoom", "interfaceZoom"],
      ["font size", "a11yTextSize"],
      ["high contrast", "strongerTerminalContrast"],
      ["theme", "a11yTheme"],
      ["blink", "a11yCursorBlink"],
      ["cursor style", "a11yCursorStyle"],
    ])("settings search for %s finds %s under Accessibility", (q, id) => {
      const hit = filterSettings(q).find((s) => s.id === id);
      expect(hit?.category).toBe("accessibility");
    });

    it("points to the high-contrast themes from the theme row (#6569)", () => {
      renderWith(defaultSettings);
      expect(query("settings-a11y-theme-link-hint")!.textContent).toContain(
        "High contrast dark or High contrast light"
      );
    });

    it.each([
      ["high-contrast-dark", "You are using High contrast dark."],
      ["high-contrast-light", "You are using High contrast light."],
    ] as const)("names the high-contrast theme in use (%s)", (theme, text) => {
      renderWith({ ...defaultSettings, theme });
      expect(query("settings-a11y-theme-link-hint")!.textContent).toContain(text);
    });

    it.each([
      ["settings-a11y-text-size-link", "Appearance settings"],
      ["settings-a11y-theme-link", "Appearance settings"],
      ["settings-a11y-cursor-style-link", "Terminal settings"],
    ])("names the destination of %s and shows a chevron (#6559)", (testId, text) => {
      renderWith(defaultSettings);
      const link = query(testId)!;
      expect(link.textContent).toBe(text);
      expect(link.getAttribute("aria-label")).toMatch(new RegExp(`^${text}: `));
      expect(link.querySelector("svg.lucide-chevron-right")).not.toBeNull();
      expect(link.className).toContain("settings-page-link");
    });

    it("renders cursor blink as a toggle, on by default (#6559)", () => {
      renderWith(defaultSettings);
      expect(query("settings-a11y-cursor-blink-link")).toBeNull();
      expect(query("settings-a11y-cursor-blink")!.getAttribute("aria-checked")).toBe("true");
      renderWith({ ...defaultSettings, cursorBlink: false });
      expect(query("settings-a11y-cursor-blink")!.getAttribute("aria-checked")).toBe("false");
    });

    it("emits cursorBlink: false when the cursor blink toggle is turned off", () => {
      const onChange = renderWith(defaultSettings);
      act(() => query("settings-a11y-cursor-blink")!.click());
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ cursorBlink: false }));
    });

    it("shares cursor blink with Settings ▸ Terminal: both pages show one value", () => {
      function BothPages() {
        const [settings, setSettings] = useState<AppSettings>(defaultSettings);
        return (
          <>
            <AccessibilitySettings settings={settings} onChange={setSettings} />
            <TerminalSettings settings={settings} onChange={setSettings} />
          </>
        );
      }
      act(() => root.render(<BothPages />));
      const a11y = () => query("settings-a11y-cursor-blink")!.getAttribute("aria-checked");
      const terminal = () => query("settings-cursor-blink")!.getAttribute("aria-checked");
      expect([a11y(), terminal()]).toEqual(["true", "true"]);
      act(() => query("settings-a11y-cursor-blink")!.click());
      expect([a11y(), terminal()]).toEqual(["false", "false"]);
      act(() => query("settings-cursor-blink")!.click());
      expect([a11y(), terminal()]).toEqual(["true", "true"]);
    });

    it("renders only the searched item", () => {
      act(() => {
        root.render(
          <AccessibilitySettings
            settings={defaultSettings}
            onChange={vi.fn()}
            visibleFields={new Set(["interfaceZoom"])}
          />
        );
      });
      expect(query("settings-interface-zoom-input")).not.toBeNull();
      expect(query("settings-reduce-motion")).toBeNull();
      expect(query("settings-a11y-text-size-link")).toBeNull();
      expect(screenReaderToggle()).toBeNull();
    });
  });
});

describe("AccessibilitySettings — default markers (#7893)", () => {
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

  it.each([
    ["settings-screen-reader-mode", "screenReaderMode", true],
    ["settings-a11y-cursor-blink", "cursorBlink", false],
    ["settings-stronger-terminal-contrast", "strongerTerminalContrast", true],
  ] as const)("%s shows Default, then Reset that unsets it", (id, key, changed) => {
    renderWith(defaultSettings);
    expect(q(`${id}-default`)).not.toBeNull();
    const onChange = renderWith({ ...defaultSettings, [key]: changed });
    act(() => q(`${id}-reset`)!.click());
    expect(onChange.mock.calls[0][0][key]).toBeUndefined();
  });
});
