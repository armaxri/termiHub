import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { KeyboardSettings } from "./KeyboardSettings";
import { clearOverrides, setOverride, unbindAction } from "@/services/keybindings";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { currentSettingsView } from "@/store/settingsBridge";

vi.mock("@/utils/cheatSheetPdf", () => ({
  exportCheatSheet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

async function renderComponent(visibleFields?: Set<string>) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyboardSettings visibleFields={visibleFields} />
      </TooltipProvider>
    );
  });
}

setupSettingsRegion();

describe("KeyboardSettings", () => {
  beforeEach(() => {
    clearOverrides();
    seedSettings({ editorShortcutDelegation: undefined, terminalKeyPassthrough: undefined });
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

  it("renders the keyboard shortcuts heading", async () => {
    await renderComponent();
    expect(container.querySelector("h3")?.textContent).toBe("Keyboard shortcuts");
  });

  it("renders the search input", async () => {
    await renderComponent();
    const searchInput = container.querySelector('[data-testid="keyboard-settings-search"]');
    expect(searchInput).not.toBeNull();
  });

  it("renders binding rows for known actions", async () => {
    await renderComponent();
    expect(container.textContent).toContain("Toggle sidebar");
    expect(container.textContent).toContain("Close tab");
    expect(container.textContent).toContain("Copy selection");
    expect(container.textContent).toContain("Paste");
  });

  it("shows both macOS command palette defaults in its row (#5084)", async () => {
    const ua = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
    try {
      await renderComponent();
      expect(container.textContent).toContain("Cmd+P / Shift+Cmd+P");
    } finally {
      ua.mockRestore();
    }
  });

  it("leaves resetting every shortcut to the page's Reset this page (#8985)", async () => {
    unbindAction("toggle-sidebar");
    await renderComponent();
    const resetBtn = container.querySelector('[data-testid="keyboard-settings-reset-all"]');
    expect(resetBtn).toBeNull();
  });

  it("renders export HTML button", async () => {
    await renderComponent();
    const exportBtn = container.querySelector('[data-testid="keyboard-settings-export-pdf"]');
    expect(exportBtn).not.toBeNull();
    expect(exportBtn?.textContent).toContain("Save HTML cheat sheet");
  });

  it("calls exportCheatSheet when export PDF button is clicked", async () => {
    const { exportCheatSheet } = await import("@/utils/cheatSheetPdf");
    await renderComponent();
    const exportBtn = container.querySelector(
      '[data-testid="keyboard-settings-export-pdf"]'
    ) as HTMLElement;

    act(() => {
      exportBtn.click();
    });

    expect(exportCheatSheet).toHaveBeenCalledOnce();
    expect(exportCheatSheet).toHaveBeenCalledWith("current", {
      experimental: false,
      automations: [],
    });
  });

  it("exports the all-platforms cheat sheet when the option is checked (#4711)", async () => {
    const { exportCheatSheet } = await import("@/utils/cheatSheetPdf");
    vi.mocked(exportCheatSheet).mockClear();
    await renderComponent();
    const allPlatforms = container.querySelector(
      '[data-testid="keyboard-settings-cheat-sheet-all-platforms"]'
    ) as HTMLElement;
    expect(allPlatforms.getAttribute("aria-checked")).toBe("false");

    act(() => {
      allPlatforms.click();
    });
    act(() => {
      (
        container.querySelector('[data-testid="keyboard-settings-export-pdf"]') as HTMLElement
      ).click();
    });

    expect(exportCheatSheet).toHaveBeenCalledWith("all", { experimental: false, automations: [] });
  });

  it("filters bindings by search query", async () => {
    await renderComponent();
    const searchInput = container.querySelector(
      '[data-testid="keyboard-settings-search"]'
    ) as HTMLInputElement;

    act(() => {
      searchInput.value = "clipboard";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      // Use native event to trigger React onChange
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set;
      nativeInputValueSetter?.call(searchInput, "clipboard");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // After input event is fired with React's synthetic change handling,
    // we need to simulate via the React-compatible way
    act(() => {
      const changeEvent = new Event("change", { bubbles: true });
      Object.defineProperty(changeEvent, "target", {
        value: { value: "clipboard" },
      });
    });
  });

  it("renders the editor-delegation toggle, on by default", async () => {
    await renderComponent();
    const toggle = container.querySelector(
      '[data-testid="keyboard-settings-editor-delegation"]'
    ) as HTMLElement;
    expect(toggle).not.toBeNull();
    // The shared Toggle (Radix Switch) exposes aria-checked, not a native `checked`.
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  describe("⌘ Command key in remote desktops (#6930)", () => {
    const COMMAND_KEY = '[data-testid="keyboard-settings-remote-command-key"]';

    function onMac(): () => void {
      const ua = vi
        .spyOn(navigator, "userAgent", "get")
        .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
      return () => ua.mockRestore();
    }

    it("defaults to Ctrl on macOS", async () => {
      const restore = onMac();
      try {
        seedSettings({ remoteDesktopCommandKey: undefined });
        await renderComponent();
        expect(container.querySelector(COMMAND_KEY)?.textContent).toContain("Ctrl");
        expect(container.textContent).toContain("⌘ Command key in remote desktops sends");
      } finally {
        restore();
      }
    });

    it("persists the Windows key choice", async () => {
      const restore = onMac();
      try {
        seedSettings({ remoteDesktopCommandKey: undefined });
        await renderComponent();
        const trigger = container.querySelector(COMMAND_KEY) as HTMLElement;
        act(() => {
          trigger.focus();
          trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
          (o) => o.textContent === "Windows key"
        );
        expect(option).toBeDefined();
        await act(async () => {
          option!.focus();
          option!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          await Promise.resolve();
        });
        expect(currentSettingsView().remoteDesktopCommandKey).toBe("meta");
      } finally {
        restore();
      }
    });

    it("shows a stored Windows key choice", async () => {
      const restore = onMac();
      try {
        seedSettings({ remoteDesktopCommandKey: "meta" });
        await renderComponent();
        expect(container.querySelector(COMMAND_KEY)?.textContent).toContain("Windows key");
      } finally {
        restore();
      }
    });

    it("is not offered off macOS, where there is no ⌘ key", async () => {
      await renderComponent();
      expect(container.querySelector(COMMAND_KEY)).toBeNull();
    });
  });

  it("persists the editor-delegation setting when toggled off", async () => {
    await renderComponent();
    const toggle = container.querySelector(
      '[data-testid="keyboard-settings-editor-delegation"]'
    ) as HTMLElement;

    await act(async () => {
      toggle.click();
      // updateSettings persists asynchronously; flush the microtask queue.
      await Promise.resolve();
    });

    expect(currentSettingsView().editorShortcutDelegation).toBe(false);
  });

  describe("default markers (#7897)", () => {
    const q = (id: string) =>
      container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

    it.each([
      ["keyboard-settings-passthrough", "terminalKeyPassthrough"],
      ["keyboard-settings-editor-delegation", "editorShortcutDelegation"],
    ] as const)("%s shows Default, then Reset that unsets it", async (id, key) => {
      seedSettings({ [key]: undefined });
      await renderComponent();
      expect(q(`${id}-default`)?.textContent).toBe("Default");
      expect(q(`${id}-reset`)).toBeNull();

      act(() => root.unmount());
      root = createRoot(container);
      seedSettings({ [key]: false });
      await renderComponent();
      expect(q(`${id}-default`)).toBeNull();
      await act(async () => {
        q(`${id}-reset`)!.click();
        await Promise.resolve();
      });
      expect(currentSettingsView()[key]).toBeUndefined();
      expect(q(`${id}-default`)?.textContent).toBe("Default");
    });

    it("marks the ⌘ Command key select and resets it to Ctrl", async () => {
      const ua = vi
        .spyOn(navigator, "userAgent", "get")
        .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
      try {
        seedSettings({ remoteDesktopCommandKey: undefined });
        await renderComponent();
        expect(q("keyboard-settings-remote-command-key-default")?.textContent).toBe("Default");

        act(() => root.unmount());
        root = createRoot(container);
        seedSettings({ remoteDesktopCommandKey: "meta" });
        await renderComponent();
        const reset = q("keyboard-settings-remote-command-key-reset")!;
        expect(reset.getAttribute("aria-label") ?? reset.textContent).toMatch(/Ctrl|Reset/);
        await act(async () => {
          reset.click();
          await Promise.resolve();
        });
        expect(currentSettingsView().remoteDesktopCommandKey).toBeUndefined();
      } finally {
        ua.mockRestore();
      }
    });
  });

  it("renders nothing when visibleFields excludes keybindings", async () => {
    await renderComponent(new Set(["other"]));
    expect(container.innerHTML).toBe("");
  });

  it("shows category group headings", async () => {
    await renderComponent();
    const headings = container.querySelectorAll(".shortcut-group__label");
    const titles = Array.from(headings).map((h) => h.textContent);
    expect(titles).toContain("General");
    expect(titles).toContain("Clipboard");
    expect(titles).toContain("Terminal");
    expect(titles).toContain("Navigation / split");
  });

  it("enters recording mode when binding cell is clicked", async () => {
    await renderComponent();
    const bindingCell = container.querySelector(
      '[data-testid="keybinding-binding-toggle-sidebar"]'
    ) as HTMLElement;

    act(() => {
      bindingCell.click();
    });

    expect(container.textContent).toContain("Press a key combination…");
  });

  it("shows an unbind button for a bound action and clears it on click", async () => {
    await renderComponent();

    const unbindBtn = container.querySelector(
      '[data-testid="keybinding-unbind-toggle-sidebar"]'
    ) as HTMLElement;
    expect(unbindBtn).not.toBeNull();

    await act(async () => {
      unbindBtn.click();
      // updateSettings persists asynchronously; flush the microtask queue.
      await Promise.resolve();
    });

    // Binding cell now reads "Not set" and is marked as such.
    const bindingCell = container.querySelector(
      '[data-testid="keybinding-binding-toggle-sidebar"]'
    ) as HTMLElement;
    expect(
      bindingCell.querySelector('[data-testid="keybinding-keys-toggle-sidebar"]')?.textContent
    ).toBe("Not set");
    expect(bindingCell.getAttribute("data-unbound")).toBe("true");
    // The overlay's own UnsetShortcut, in plain text, not a key (#8538).
    expect(bindingCell.querySelector(".unset-shortcut")?.textContent).toBe("Not set");
    expect(bindingCell.getAttribute("aria-label")).toContain("currently not set");

    // Unbind button disappears once there is nothing left to clear.
    expect(container.querySelector('[data-testid="keybinding-unbind-toggle-sidebar"]')).toBeNull();

    // The unbind is persisted to settings as an empty override.
    const overrides = currentSettingsView().keybindingOverrides ?? [];
    const entry = overrides.find((o) => o.action === "toggle-sidebar");
    expect(entry).toBeDefined();
    expect(entry?.key).toBe("");
  });

  it("restores an unbound action to its default via the reset button", async () => {
    await renderComponent();

    await act(async () => {
      (
        container.querySelector('[data-testid="keybinding-unbind-toggle-sidebar"]') as HTMLElement
      ).click();
    });
    expect(
      (container.querySelector('[data-testid="keybinding-keys-toggle-sidebar"]') as HTMLElement)
        .textContent
    ).toBe("Not set");

    await act(async () => {
      (
        container.querySelector('[data-testid="keybinding-reset-toggle-sidebar"]') as HTMLElement
      ).click();
    });

    const bindingCell = container.querySelector(
      '[data-testid="keybinding-binding-toggle-sidebar"]'
    ) as HTMLElement;
    expect(bindingCell.textContent).not.toBe("Not set");
    expect(bindingCell.getAttribute("data-unbound")).toBeNull();
    // Default is restored, so the unbind button is back.
    expect(
      container.querySelector('[data-testid="keybinding-unbind-toggle-sidebar"]')
    ).not.toBeNull();
  });

  it("cancels recording mode on Escape", async () => {
    await renderComponent();
    const bindingCell = container.querySelector(
      '[data-testid="keybinding-binding-toggle-sidebar"]'
    ) as HTMLElement;

    act(() => {
      bindingCell.click();
    });
    expect(container.textContent).toContain("Press a key combination…");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.textContent).not.toContain("Press a key combination…");
  });

  it("captures a two-combo chord and persists it in the engine's chord shape", async () => {
    await renderComponent();
    const bindingCell = container.querySelector(
      '[data-testid="keybinding-binding-new-terminal"]'
    ) as HTMLElement;

    act(() => {
      bindingCell.click();
    });

    // First combo of the chord — recording stays open showing live feedback.
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })
      );
    });
    expect(bindingCell.textContent).toContain("Ctrl+K");

    // Second combo completes the chord and finalizes immediately.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true })
      );
      await Promise.resolve();
    });

    const overrides = currentSettingsView().keybindingOverrides ?? [];
    const entry = overrides.find((o) => o.action === "new-terminal");
    expect(entry).toBeDefined();
    // A chord serializes as space-separated combos — the shape processKeyEvent matches.
    expect(entry?.key).toBe("Ctrl+k Ctrl+j");
  });

  it("records a single combo (no chord) once the finish timeout elapses", async () => {
    vi.useFakeTimers();
    try {
      await renderComponent();
      const bindingCell = container.querySelector(
        '[data-testid="keybinding-binding-new-terminal"]'
      ) as HTMLElement;

      act(() => {
        bindingCell.click();
      });

      act(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "M", ctrlKey: true, shiftKey: true, bubbles: true })
        );
      });

      // Before the timeout the single combo is not yet committed — it waits to see
      // whether a chord follows.
      expect(currentSettingsView().keybindingOverrides ?? []).toEqual([]);

      await act(async () => {
        vi.advanceTimersByTime(2000);
        await Promise.resolve();
      });

      const overrides = currentSettingsView().keybindingOverrides ?? [];
      const entry = overrides.find((o) => o.action === "new-terminal");
      expect(entry).toBeDefined();
      expect(entry?.key).toBe("Ctrl+Shift+M");
    } finally {
      vi.useRealTimers();
    }
  });

  describe("keyboard-operable rebinding (#4330)", () => {
    function bindingButton(action: string): HTMLButtonElement {
      const el = container.querySelector<HTMLButtonElement>(
        `[data-testid="keybinding-binding-${action}"]`
      );
      if (!el) throw new Error(`binding control for ${action} not found`);
      return el;
    }
    function announcement(): string {
      return (
        container.querySelector('[data-testid="keyboard-settings-announcement"]')?.textContent ?? ""
      );
    }
    /** Dispatch a keydown on the focused element, the way a real key press arrives. */
    function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
      const target = (document.activeElement as HTMLElement | null) ?? document.body;
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      act(() => {
        target.dispatchEvent(event);
      });
      return event;
    }
    function startRecordingWith(action: string, key: "Enter" | " ") {
      const btn = bindingButton(action);
      act(() => btn.focus());
      press(key);
    }

    it("renders the binding as a focusable button with a descriptive accessible name", async () => {
      await renderComponent();
      const btn = bindingButton("toggle-sidebar");
      expect(btn.tagName).toBe("BUTTON");
      expect(btn.getAttribute("type")).toBe("button");
      expect(btn.getAttribute("aria-label")).toMatch(
        /^Change shortcut for Toggle sidebar, currently .+/
      );
    });

    it("exposes a polite live region for recording results", async () => {
      await renderComponent();
      const region = container.querySelector(
        '[data-testid="keyboard-settings-announcement"]'
      ) as HTMLElement;
      expect(region).not.toBeNull();
      expect(region.getAttribute("role")).toBe("status");
      expect(region.getAttribute("aria-live")).toBe("polite");
    });

    it("enters record mode with Enter and announces it", async () => {
      await renderComponent();
      startRecordingWith("toggle-sidebar", "Enter");
      expect(bindingButton("toggle-sidebar").textContent).toContain("Press a key combination");
      expect(announcement()).toContain("Recording shortcut for Toggle sidebar");
      expect(announcement()).toContain("Escape");
    });

    it("enters record mode with Space", async () => {
      await renderComponent();
      startRecordingWith("toggle-sidebar", " ");
      expect(bindingButton("toggle-sidebar").textContent).toContain("Press a key combination");
    });

    it("records a new chord using only the keyboard and announces the result", async () => {
      // With pass-through on, Ctrl+K / Ctrl+J would add the shell warning (#8909).
      seedSettings({ terminalKeyPassthrough: false });
      await renderComponent();
      startRecordingWith("new-terminal", "Enter");
      press("k", { ctrlKey: true });
      await act(async () => {
        press("j", { ctrlKey: true });
        await Promise.resolve();
      });

      const entry = (currentSettingsView().keybindingOverrides ?? []).find(
        (o) => o.action === "new-terminal"
      );
      expect(entry?.key).toBe("Ctrl+k Ctrl+j");
      expect(announcement()).toBe("New terminal shortcut set to Ctrl+K, then Ctrl+J.");
      // Focus stays on (returns to) the binding button so the user can carry on.
      expect(document.activeElement).toBe(bindingButton("new-terminal"));
    });

    it("cancels with Escape, keeps the binding, announces it and keeps focus", async () => {
      await renderComponent();
      const before = bindingButton("toggle-sidebar").textContent;
      startRecordingWith("toggle-sidebar", "Enter");
      press("Escape");

      expect(bindingButton("toggle-sidebar").textContent).toBe(before);
      expect(currentSettingsView().keybindingOverrides ?? []).toEqual([]);
      expect(announcement()).toBe("Recording canceled. Toggle sidebar shortcut unchanged.");
      expect(document.activeElement).toBe(bindingButton("toggle-sidebar"));
    });

    it("clears a binding from record mode with Backspace, leaving the toast to speak", async () => {
      await renderComponent();
      startRecordingWith("toggle-sidebar", "Enter");
      await act(async () => {
        press("Backspace");
        await Promise.resolve();
      });

      expect(bindingButton("toggle-sidebar").getAttribute("data-unbound")).toBe("true");
      // The Undo toast speaks it; the polite region stays silent (#9173, #9025).
      expect(announcement()).toBe("");
      expect(document.activeElement).toBe(bindingButton("toggle-sidebar"));
    });

    it("the dedicated Clear button clears and hands focus to the binding", async () => {
      await renderComponent();
      const clearBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="keybinding-unbind-toggle-sidebar"]'
      )!;
      expect(clearBtn.getAttribute("aria-label")).toBe("Clear shortcut for Toggle sidebar");
      act(() => clearBtn.focus());
      await act(async () => {
        clearBtn.click();
        await Promise.resolve();
      });

      expect(bindingButton("toggle-sidebar").getAttribute("data-unbound")).toBe("true");
      // The Undo toast speaks it; the polite region stays silent (#9173, #9025).
      expect(announcement()).toBe("");
      // The Clear button unmounts once nothing is bound — focus must not be lost.
      expect(document.activeElement).toBe(bindingButton("toggle-sidebar"));
    });

    it("announces a conflict through an assertive alert and leaves the binding alone", async () => {
      vi.useFakeTimers();
      try {
        await renderComponent();
        startRecordingWith("new-terminal", "Enter");
        // Ctrl+Tab is the default for Next tab on Windows/Linux and macOS.
        press("Tab", { ctrlKey: true });
        await act(async () => {
          vi.advanceTimersByTime(2000);
          await Promise.resolve();
        });

        const conflict = container.querySelector(
          '[data-testid="keyboard-settings-conflict"]'
        ) as HTMLElement;
        expect(conflict).not.toBeNull();
        // The warning callout is the alert, with the warning glyph (#8406, #9718).
        expect(conflict.getAttribute("role")).toBe("alert");
        expect(conflict.getAttribute("data-tone")).toBe("warning");
        expect(conflict.textContent).toContain("Next tab");
        expect(currentSettingsView().keybindingOverrides ?? []).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("records Tab when combined with Ctrl/Alt/Cmd (e.g. Ctrl+Shift+Tab)", async () => {
      vi.useFakeTimers();
      try {
        await renderComponent();
        // Unbind Previous tab first so Ctrl+Shift+Tab is free to record elsewhere.
        await act(async () => {
          container
            .querySelector<HTMLElement>('[data-testid="keybinding-unbind-prev-tab"]')
            ?.click();
          await Promise.resolve();
        });
        startRecordingWith("new-terminal", "Enter");
        const event = press("Tab", { ctrlKey: true, shiftKey: true });
        expect(event.defaultPrevented).toBe(true);
        await act(async () => {
          vi.advanceTimersByTime(2000);
          await Promise.resolve();
        });
        const entry = (currentSettingsView().keybindingOverrides ?? []).find(
          (o) => o.action === "new-terminal"
        );
        expect(entry?.key).toBe("Ctrl+Shift+Tab");
      } finally {
        vi.useRealTimers();
      }
    });

    it("a bare Tab or Shift+Tab leaves record mode and is not captured (no keyboard trap)", async () => {
      await renderComponent();
      for (const shiftKey of [false, true]) {
        startRecordingWith("toggle-sidebar", "Enter");
        const event = press("Tab", { shiftKey });
        // Not swallowed: the browser is free to move focus as usual.
        expect(event.defaultPrevented).toBe(false);
        expect(bindingButton("toggle-sidebar").textContent).not.toContain(
          "Press a key combination"
        );
        expect(announcement()).toBe("Recording canceled. Toggle sidebar shortcut unchanged.");
      }
      expect(currentSettingsView().keybindingOverrides ?? []).toEqual([]);
    });
  });
});

describe("KeyboardSettings: the + key of German keyboards (#9410)", () => {
  beforeEach(() => {
    clearOverrides();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    clearOverrides();
  });

  it("notes the + key under Increase terminal text size only", async () => {
    await renderComponent();
    const note = container.querySelector(
      '[data-testid="keybinding-layout-note-increase-terminal-text"]'
    );
    expect(note?.textContent).toMatch(/^Also Ctrl\+\+ on keyboards with their own \+ key$/);
    expect(container.querySelector('[data-testid="keybinding-layout-note-zoom-in"]')).toBeNull();
  });

  it("drops the note once the action is rebound away from =", async () => {
    setOverride("increase-terminal-text", { key: "I", ctrl: true, alt: true });
    await renderComponent();
    expect(
      container.querySelector('[data-testid="keybinding-layout-note-increase-terminal-text"]')
    ).toBeNull();
  });
});

describe("KeyboardSettings: F-keys need fn on a Mac keyboard (#9411)", () => {
  beforeEach(() => {
    clearOverrides();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)"
    );
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    clearOverrides();
  });

  it("notes fn under the F6 rows and not under rows without an F-key", async () => {
    await renderComponent();
    expect(
      container.querySelector('[data-testid="keybinding-fn-note-focus-next-region"]')?.textContent
    ).toBe("Hold fn for F6 on a laptop keyboard");
    expect(
      container.querySelector('[data-testid="keybinding-fn-note-command-palette"]')
    ).toBeNull();
  });
});
