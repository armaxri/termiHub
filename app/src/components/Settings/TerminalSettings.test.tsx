import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { resolveAgainst } from "@/test/settingsUpdate";
import { createRoot, Root } from "react-dom/client";
import { AppSettings } from "@/types/connection";
import { TerminalSettings } from "./TerminalSettings";
import { getPlatform } from "@/utils/platform";

vi.mock("@/utils/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/platform")>();
  return { ...actual, getPlatform: vi.fn(() => "macos") };
});

vi.mock("@/themes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/themes")>();
  return {
    ...actual,
    applyTheme: vi.fn(),
    onThemeChange: vi.fn(() => vi.fn()),
  };
});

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
      <TerminalSettings settings={settings} onChange={resolveAgainst(settings, onChange)} />
    );
  });
  return onChange;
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

function scrollbackInput(): HTMLInputElement {
  const label = Array.from(container.querySelectorAll(".settings-form__label")).find(
    (el) => el.textContent === "Scrollback buffer"
  );
  return label?.closest(".settings-form__field")?.querySelector("input") as HTMLInputElement;
}

describe("TerminalSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("holds no Open saved file in tab; the setting is retired (#10114)", () => {
    renderWith(defaultSettings);
    expect(
      container.querySelector("[data-testid='settings-ask-open-saved-file-in-tab']")
    ).toBeNull();
  });

  function rightClickTrigger(): HTMLButtonElement {
    return container.querySelector(
      '[data-testid="settings-right-click-behavior"]'
    ) as HTMLButtonElement;
  }

  it("renders the right-click behavior dropdown as a shared Select primitive", () => {
    renderWith(defaultSettings);
    const trigger = rightClickTrigger();
    expect(trigger).not.toBeNull();
    expect(trigger.classList.contains("ui-select__trigger")).toBe(true);
  });

  it("shows Platform default when rightClickBehavior is undefined", () => {
    renderWith(defaultSettings);
    // Radix renders the selected option's label into the trigger.
    expect(rightClickTrigger().textContent).toContain("Platform default");
  });

  it("reflects contextMenu setting value", () => {
    renderWith({ ...defaultSettings, rightClickBehavior: "contextMenu" });
    expect(rightClickTrigger().textContent).toContain("Context menu");
  });

  it("reflects quickAction setting value", () => {
    renderWith({ ...defaultSettings, rightClickBehavior: "quickAction" });
    expect(rightClickTrigger().textContent).toContain("Quick copy/paste");
  });

  it("lists every right-click option when opened", () => {
    renderWith(defaultSettings);
    const trigger = rightClickTrigger();
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const labels = Array.from(document.querySelectorAll('[role="option"]')).map(
      (o) => o.textContent
    );
    expect(labels.join(" ")).toContain("Platform default");
    expect(labels.join(" ")).toContain("Context menu");
    expect(labels.join(" ")).toContain("Quick copy/paste");
  });

  it("hides right-click behavior when visibleFields excludes it", () => {
    act(() => {
      root.render(
        <TerminalSettings
          settings={defaultSettings}
          onChange={vi.fn()}
          visibleFields={new Set(["cursorStyle"])}
        />
      );
    });

    const labels = Array.from(container.querySelectorAll(".settings-form__label"));
    const rightClickLabel = labels.find((el) => el.textContent === "Right-click behavior");
    expect(rightClickLabel).toBeUndefined();
  });

  it("renders the scrollback buffer input", () => {
    renderWith(defaultSettings);
    const labels = Array.from(container.querySelectorAll(".settings-form__label"));
    const label = labels.find((el) => el.textContent === "Scrollback buffer");
    expect(label).toBeDefined();

    const field = label?.closest(".settings-form__field");
    const input = field?.querySelector("input[role='spinbutton']") as HTMLInputElement | null;
    expect(input).not.toBeNull();
  });

  it("shows the effective default scrollback as field text with a Default tag (#5632)", () => {
    renderWith(defaultSettings);
    expect(scrollbackInput().value).toBe("10000");
    expect(scrollbackInput().placeholder).toBe("");
    const tag = container.querySelector('[data-testid="settings-scrollback-buffer-default"]');
    expect(tag?.textContent).toBe("Default");
    expect(tag?.closest(".settings-form__label-row")).not.toBeNull();
    expect(container.querySelector('[data-testid="settings-scrollback-buffer-reset"]')).toBeNull();
  });

  it("formats the scrollback hint the way the field shows numbers (#5632)", () => {
    renderWith(defaultSettings);
    const hint = scrollbackInput().closest(".settings-form__field")?.textContent ?? "";
    expect(hint).toContain("1000000");
    expect(hint).not.toMatch(/\d \d{3}/);
  });

  it("resets a custom scrollback back to the default (#5554)", () => {
    const onChange = renderWith({ ...defaultSettings, scrollbackBuffer: 25000 });
    const reset = container.querySelector(
      '[data-testid="settings-scrollback-buffer-reset"]'
    ) as HTMLButtonElement;
    act(() => reset.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ scrollbackBuffer: undefined }));
  });

  it("renders the scrollback buffer through the shared NumberInput primitive (#1453)", () => {
    renderWith(defaultSettings);
    expect(scrollbackInput().classList.contains("ui-input")).toBe(true);
  });

  it("editing the scrollback buffer emits the parsed number (#1453)", () => {
    const onChange = renderWith(defaultSettings);
    commitValue(scrollbackInput(), "50000");
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ scrollbackBuffer: 50000 }));
  });

  it("clearing the scrollback buffer emits undefined instead of coercing (#1453)", () => {
    const onChange = renderWith({ ...defaultSettings, scrollbackBuffer: 25000 });
    commitValue(scrollbackInput(), "");
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ scrollbackBuffer: undefined }));
  });

  it("does not save a negative or oversized scrollback (#7136)", () => {
    const onChange = renderWith(defaultSettings);
    commitValue(scrollbackInput(), "-5");
    commitValue(scrollbackInput(), "5000000");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("reflects a custom scrollbackBuffer value", () => {
    renderWith({ ...defaultSettings, scrollbackBuffer: 25000 });
    const labels = Array.from(container.querySelectorAll(".settings-form__label"));
    const field = labels
      .find((el) => el.textContent === "Scrollback buffer")
      ?.closest(".settings-form__field");
    const input = field?.querySelector("input[role='spinbutton']") as HTMLInputElement;
    expect(input.value).toBe("25000");
  });

  it("renders the cursor style as a shared Select reflecting the value", () => {
    renderWith({ ...defaultSettings, cursorStyle: "underline" });
    const trigger = container.querySelector(
      '[data-testid="settings-cursor-style"]'
    ) as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(trigger.classList.contains("ui-select__trigger")).toBe(true);
    expect(trigger.textContent).toContain("Underline");
  });

  it("renders the cursor blink control as a shared Toggle and flips onChange", () => {
    const onChange = renderWith({ ...defaultSettings, cursorBlink: true });
    const label = Array.from(container.querySelectorAll(".settings-form__label")).find(
      (el) => el.textContent === "Cursor blink"
    );
    const toggle = label?.closest(".settings-form__field")?.querySelector('[role="switch"]') as
      | HTMLElement
      | undefined;
    expect(toggle).toBeTruthy();
    expect(toggle!.getAttribute("aria-checked")).toBe("true");
    act(() => toggle!.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ cursorBlink: false }));
  });

  it("renders the command status marks toggle, on by default, and flips onChange (#3415)", () => {
    const onChange = renderWith(defaultSettings);
    const toggle = container.querySelector(
      '[data-testid="settings-terminal-command-decorations"]'
    ) as HTMLElement | null;
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("true");
    act(() => toggle!.click());
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ terminalCommandDecorations: false })
    );
  });

  describe("the command-marks group (#5633)", () => {
    const group = () => container.querySelector('[data-testid="settings-command-marks"]');
    const labelsIn = (el: Element | null) =>
      Array.from(el?.querySelectorAll(".settings-form__label") ?? []).map((l) => l.textContent);

    it("puts both command-mark toggles under one Command marks heading", () => {
      renderWith(defaultSettings);
      expect(group()).not.toBeNull();
      expect(group()!.querySelector("h4")?.textContent).toBe("Command marks");
      expect(labelsIn(group())).toEqual([
        "Show command marks",
        "Add shell hook to new sessions automatically",
      ]);
      expect(
        group()!.querySelector('[data-testid="settings-terminal-command-decorations"]')
      ).not.toBeNull();
      expect(
        group()!.querySelector('[data-testid="settings-default-shell-integration"]')
      ).not.toBeNull();
    });

    it("nests the shell-hook toggle under Show command marks", () => {
      renderWith(defaultSettings);
      const hook = group()!.querySelector('[data-testid="settings-default-shell-integration"]')!;
      expect(hook.closest(".settings-panel__nested")).not.toBeNull();
    });

    it("keeps the shell hook off by default and flips defaultShellIntegration", () => {
      const onChange = renderWith(defaultSettings);
      const toggle = container.querySelector(
        '[data-testid="settings-default-shell-integration"]'
      ) as HTMLElement;
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      act(() => toggle.click());
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ defaultShellIntegration: true })
      );
    });

    describe("says why marks are missing while the shell hook is off (#6697)", () => {
      const hookHint = () =>
        container.querySelector('[data-testid="settings-default-shell-integration-hint"]');

      it("warns under the hook toggle while marks are on and the hook is off", () => {
        renderWith(defaultSettings);
        expect(hookHint()?.textContent).toBe(
          "Command marks need this hook. Turn it on here or per connection."
        );
        expect(hookHint()?.className).toContain("settings-form__hint--warning");
        // The marks stay switchable: a connection can turn its own hook on.
        const marks = container.querySelector(
          '[data-testid="settings-terminal-command-decorations"]'
        ) as HTMLButtonElement;
        expect(marks.disabled).toBe(false);
      });

      it("shows the plain hint once the hook is on", () => {
        renderWith({ ...defaultSettings, defaultShellIntegration: true });
        expect(hookHint()?.textContent).toBe(
          "Turn the shell hook on for new local, SSH and WSL connections."
        );
        expect(hookHint()?.className).not.toContain("settings-form__hint--warning");
      });

      it("shows the plain hint while marks are off", () => {
        renderWith({ ...defaultSettings, terminalCommandDecorations: false });
        expect(hookHint()?.className).not.toContain("settings-form__hint--warning");
      });
    });

    it("hides the group when search matches neither toggle", () => {
      act(() => {
        root.render(
          <TerminalSettings
            settings={defaultSettings}
            onChange={vi.fn()}
            visibleFields={new Set(["cursorBlink"])}
          />
        );
      });
      expect(group()).toBeNull();
    });
  });

  it("reflects a disabled command status marks setting", () => {
    renderWith({ ...defaultSettings, terminalCommandDecorations: false });
    const toggle = container.querySelector(
      '[data-testid="settings-terminal-command-decorations"]'
    ) as HTMLElement;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("renders the inline images toggle, on by default, and flips onChange", () => {
    const onChange = renderWith(defaultSettings);
    const toggle = container.querySelector(
      '[data-testid="settings-terminal-inline-images"]'
    ) as HTMLElement | null;
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("true");
    act(() => toggle!.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ terminalInlineImages: false }));
  });

  it("reflects a disabled inline images setting", () => {
    renderWith({ ...defaultSettings, terminalInlineImages: false });
    const toggle = container.querySelector(
      '[data-testid="settings-terminal-inline-images"]'
    ) as HTMLElement;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("renders the combine emoji toggle, off by default, and flips onChange (#4177)", () => {
    const onChange = renderWith(defaultSettings);
    const toggle = container.querySelector(
      '[data-testid="settings-terminal-combine-emoji"]'
    ) as HTMLElement | null;
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("false");
    act(() => toggle!.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ combineEmoji: true }));
  });

  it("renders the background output mark toggle, on by default, and flips onChange (#8360)", () => {
    const onChange = renderWith(defaultSettings);
    const toggle = container.querySelector(
      '[data-testid="settings-terminal-background-output-mark"]'
    ) as HTMLElement | null;
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("true");
    act(() => toggle!.click());
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ backgroundTabOutputMark: false })
    );
  });

  it("renders the bell as a shared Select, Visual by default (#8495)", () => {
    renderWith(defaultSettings);
    const trigger = container.querySelector(
      '[data-testid="settings-terminal-bell"]'
    ) as HTMLButtonElement | null;
    expect(trigger).not.toBeNull();
    expect(trigger!.classList.contains("ui-select__trigger")).toBe(true);
    expect(trigger!.textContent).toContain("Visual");
    expect(
      container.querySelector('[data-testid="settings-terminal-bell-hint"]')?.textContent
    ).toContain("terminal bell");
  });

  it("shows the bell Off once switched off (#8495)", () => {
    renderWith({ ...defaultSettings, terminalBell: "off" });
    const trigger = container.querySelector(
      '[data-testid="settings-terminal-bell"]'
    ) as HTMLButtonElement;
    expect(trigger.textContent).toContain("Off");
  });

  it("shows the background output mark toggle off once switched off (#8360)", () => {
    renderWith({ ...defaultSettings, backgroundTabOutputMark: false });
    const toggle = container.querySelector(
      '[data-testid="settings-terminal-background-output-mark"]'
    ) as HTMLElement;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("labels combine emoji as experimental and warns about cursor drift", () => {
    renderWith({ ...defaultSettings, combineEmoji: true });
    const toggle = container.querySelector(
      '[data-testid="settings-terminal-combine-emoji"]'
    ) as HTMLElement;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const field = toggle.closest(".settings-form__field");
    expect(field?.querySelector(".settings-form__label")?.textContent).toBe(
      "Combine emoji (experimental)"
    );
    expect(field?.querySelector(".settings-form__hint")?.textContent?.toLowerCase()).toContain(
      "cursor"
    );
  });

  it("explains the memory cost behind the scrollback help tip (#5843)", () => {
    renderWith(defaultSettings);
    const help = container.querySelector<HTMLElement>(
      '[data-testid="settings-scrollback-buffer-help"]'
    );
    expect(help).not.toBeNull();
    act(() => help?.click());
    expect(document.body.textContent?.toLowerCase()).toContain("memory");
  });

  it("hides scrollback buffer when visibleFields excludes it", () => {
    act(() => {
      root.render(
        <TerminalSettings
          settings={defaultSettings}
          onChange={vi.fn()}
          visibleFields={new Set(["cursorStyle"])}
        />
      );
    });

    const labels = Array.from(container.querySelectorAll(".settings-form__label"));
    const label = labels.find((el) => el.textContent === "Scrollback buffer");
    expect(label).toBeUndefined();
  });

  describe("copy on select and middle-click paste (#6755)", () => {
    const toggle = (id: string) =>
      container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

    afterEach(() => {
      vi.mocked(getPlatform).mockReturnValue("macos");
    });

    it("shows both off by default on macOS and Windows", () => {
      for (const platform of ["macos", "windows"] as const) {
        vi.mocked(getPlatform).mockReturnValue(platform);
        renderWith(defaultSettings);
        expect(toggle("settings-copy-on-select")!.getAttribute("aria-checked")).toBe("false");
        expect(toggle("settings-middle-click-paste")!.getAttribute("aria-checked")).toBe("false");
      }
    });

    it("shows both on by default on Linux", () => {
      vi.mocked(getPlatform).mockReturnValue("linux");
      renderWith(defaultSettings);
      expect(toggle("settings-copy-on-select")!.getAttribute("aria-checked")).toBe("true");
      expect(toggle("settings-middle-click-paste")!.getAttribute("aria-checked")).toBe("true");
    });

    it("shows a stored value over the platform default", () => {
      vi.mocked(getPlatform).mockReturnValue("linux");
      renderWith({ ...defaultSettings, copyOnSelect: false, middleClickPaste: false });
      expect(toggle("settings-copy-on-select")!.getAttribute("aria-checked")).toBe("false");
      expect(toggle("settings-middle-click-paste")!.getAttribute("aria-checked")).toBe("false");
    });

    it("stores the setting when toggled", () => {
      const onChange = renderWith(defaultSettings);
      act(() => toggle("settings-copy-on-select")!.click());
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ copyOnSelect: true }));
      act(() => toggle("settings-middle-click-paste")!.click());
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ middleClickPaste: true }));
    });
  });
  describe("session transcripts retention (#7761)", () => {
    function input(label: string): HTMLInputElement {
      const el = Array.from(container.querySelectorAll(".settings-form__label")).find(
        (l) => l.textContent === label
      );
      return el?.closest(".settings-form__field")?.querySelector("input") as HTMLInputElement;
    }

    it("shows 30 days and 1024 MB as the defaults", () => {
      renderWith(defaultSettings);
      expect(
        container.querySelector('[data-testid="settings-session-transcripts"]')
      ).not.toBeNull();
      expect(input("Delete transcripts after").value).toBe("30");
      expect(input("Folder size limit").value).toBe("1024");
    });

    it("says the limits clean up the transcripts folder, with no file choice (#10113)", () => {
      renderWith(defaultSettings);
      const section = container.querySelector('[data-testid="settings-session-transcripts"]');
      expect(section?.textContent).toContain("clean up the transcripts folder");
      expect(section?.textContent).not.toMatch(/file you choose/i);
    });

    it("saves an edited maximum age and size", () => {
      const onChange = renderWith(defaultSettings);
      commitValue(input("Delete transcripts after"), "7");
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ sessionLogRetentionDays: 7 })
      );
      commitValue(input("Folder size limit"), "200");
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ sessionLogMaxSizeMb: 200 }));
    });

    it("resets a custom maximum age back to the default", () => {
      const onChange = renderWith({ ...defaultSettings, sessionLogRetentionDays: 7 });
      const reset = container.querySelector(
        '[data-testid="settings-session-log-retention-days-reset"]'
      ) as HTMLButtonElement;
      act(() => reset.click());
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ sessionLogRetentionDays: undefined })
      );
    });

    it("does not save a value outside the range", () => {
      const onChange = renderWith(defaultSettings);
      commitValue(input("Delete transcripts after"), "0");
      commitValue(input("Folder size limit"), "-1");
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
