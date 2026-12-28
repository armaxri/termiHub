import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ShortcutsOverlay } from "./ShortcutsOverlay";
import { useAppStore } from "@/store/appStore";
import { RELEASE_CHORD_ACTION, clearOverrides, setOverride } from "@/services/keybindings";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

describe("ShortcutsOverlay", () => {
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

  it("renders nothing when closed", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={false} onOpenChange={vi.fn()} />);
    });
    expect(document.querySelector('[data-testid="shortcuts-overlay"]')).toBeNull();
  });

  it("renders the overlay when open", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const overlay = document.querySelector('[data-testid="shortcuts-overlay"]');
    expect(overlay).not.toBeNull();
  });

  it("renders through the shared Modal primitive", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    // The shell comes from the Modal primitive (.ui-modal), not a bespoke overlay.
    const modal = document.querySelector('.ui-modal[data-testid="shortcuts-overlay"]');
    expect(modal).not.toBeNull();
    expect(modal?.querySelector(".ui-modal__title")?.textContent).toBe("Keyboard shortcuts");
  });

  it("shows the title", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    expect(document.querySelector(".ui-modal__title")?.textContent).toBe("Keyboard shortcuts");
  });

  it("renders the search input", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    expect(document.querySelector('[data-testid="shortcuts-overlay-search"]')).not.toBeNull();
  });

  it("shows binding rows for known actions", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const content = document.querySelector('[data-testid="shortcuts-overlay"]')?.textContent ?? "";
    expect(content).toContain("Toggle sidebar");
    expect(content).toContain("Close tab");
    expect(content).toContain("Copy selection");
    expect(content).toContain("Paste");
  });

  it("shows a single Shortcut column instead of per-platform columns (#4711)", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const headerTexts = Array.from(
      document.querySelectorAll(".shortcuts-overlay__table thead th")
    ).map((h) => h.textContent);
    expect(headerTexts).toEqual(["Action", "Shortcut"]);
    expect(document.body.textContent).not.toContain("Win / Linux");
    expect(document.body.textContent).not.toContain("macOS");
  });

  it("lists both macOS command palette shortcuts (#5084)", () => {
    clearOverrides();
    const ua = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
    try {
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      const row = document.querySelector('[data-testid="shortcut-row-command-palette"]');
      expect(row?.textContent).toContain("Cmd+P / Shift+Cmd+P");
    } finally {
      ua.mockRestore();
    }
  });

  it("shows category group labels", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const labels = document.querySelectorAll(".shortcut-group__label");
    const texts = Array.from(labels).map((l) => l.textContent);
    expect(texts).toContain("General");
    expect(texts).toContain("Clipboard");
    expect(texts).toContain("Terminal");
  });

  it("shows a scope hint on each limited action's row", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const hints = Array.from(document.querySelectorAll(".shortcut-row__scope")).map(
      (el) => el.textContent
    );
    // The terminal-scoped find and an editor-delegated clipboard action; a
    // global action says nothing (#6905).
    expect(hints).not.toContain("Everywhere");
    expect(hints).toContain("Terminal tabs");
    expect(hints).toContain("Except in text fields and editors");
    // No internal words (#6478).
    expect(hints).not.toContain("All tabs");
    expect(hints).not.toContain("Yields to editors & inputs");
  });

  describe("one row per action, and keys that are not set (#6478)", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      clearOverrides();
    });

    function render(userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)") {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
    }

    function actionNames(): string[] {
      return Array.from(
        // The rebindable actions; "In lists and tabs" repeats words per widget.
        document.querySelectorAll('[data-testid^="shortcut-row-"] .shortcuts-overlay__action'),
        (td) => td.firstChild?.textContent ?? ""
      );
    }

    it("lists no action twice", () => {
      render();
      const names = actionNames();
      expect(new Set(names).size).toBe(names.length);
      expect(names.filter((n) => n.startsWith("Show keyboard shortcuts"))).toEqual([
        "Show keyboard shortcuts",
      ]);
      expect(
        document.querySelector('[data-testid="shortcut-row-show-shortcuts-outside-terminal"]')
      ).toBeNull();
      expect(
        document.querySelector('[data-testid="shortcut-row-focus-next-region-anywhere"]')
      ).toBeNull();
    });

    it("names the + key next to Ctrl+= for the terminal text size (#9410)", () => {
      render();
      const key = document.querySelector('[data-testid="shortcut-key-increase-terminal-text"]');
      expect(key?.querySelector("kbd")?.textContent).toBe("Ctrl+=");
      expect(key?.textContent).toBe("Ctrl+= also Ctrl++ on keyboards with their own + key");
      expect(document.querySelector('[data-testid="shortcut-key-zoom-in"]')?.textContent).toBe(
        "Ctrl+Shift+="
      );
    });

    it("lists the layout-safe second key of New terminal (#9410)", () => {
      render();
      expect(
        document.querySelector('[data-testid="shortcut-key-new-terminal"] kbd')?.textContent
      ).toBe("Ctrl+Shift+` / Shift+Alt+N");
    });

    it("on macOS notes fn next to F-keys and lists Cmd+Esc for the region keys (#9411)", () => {
      render("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
      const bare = document.querySelector('[data-testid="shortcut-key-focus-next-region"]');
      expect(bare?.textContent).toBe("F6 hold fn for F6 on a laptop keyboard");
      const anywhere = document.querySelector(
        '[data-testid="shortcut-key-focus-next-region-anywhere"]'
      );
      expect(anywhere?.querySelector("kbd")?.textContent).toBe("Cmd+F6 / Cmd+Esc");
      expect(anywhere?.textContent).toContain("in terminals, hold fn for F6 on a laptop keyboard");
      expect(
        document.querySelector('[data-testid="shortcut-key-command-palette"]')?.textContent
      ).not.toContain("fn");
    });

    it("adds no fn note on Windows/Linux (#9411)", () => {
      render();
      expect(
        document.querySelector('[data-testid="shortcut-key-focus-next-region"]')?.textContent
      ).toBe("F6");
    });

    it("shows both keys of Show keyboard shortcuts, the terminal one marked", () => {
      render();
      const row = document.querySelector('[data-testid="shortcut-row-show-shortcuts"]');
      const keys = Array.from(row?.querySelectorAll("kbd") ?? [], (k) => k.textContent);
      expect(keys).toEqual(["F1", "Ctrl+F1"]);
      expect(row?.querySelector('[data-testid="shortcut-key-show-shortcuts"]')?.textContent).toBe(
        "Ctrl+F1 in terminals"
      );
      expect(
        row?.querySelector('[data-testid="shortcut-key-show-shortcuts-outside-terminal"]')
          ?.textContent
      ).toBe("F1");
      // It works everywhere, so the row carries no scope hint (#6905).
      expect(row?.querySelector(".shortcut-row__scope")).toBeNull();
    });

    it("finds a row by its second key's name", () => {
      render();
      act(() => {
        const input = document.querySelector<HTMLInputElement>(
          'input[data-testid="shortcuts-overlay-search"]'
        )!;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(input, "not from terminal");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(document.querySelector('[data-testid="shortcut-row-show-shortcuts"]')).not.toBeNull();
    });

    it('says "Not set" as plain text, not as a key cap', () => {
      render();
      // An unset action shows on a name search only (#9775).
      act(() => {
        const input = document.querySelector<HTMLInputElement>(
          'input[data-testid="shortcuts-overlay-search"]'
        )!;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(input, "show services");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const row = document.querySelector('[data-testid="shortcut-row-show-services"]');
      expect(row?.querySelector("kbd")).toBeNull();
      // The shared UnsetShortcut, as Settings ▸ Keyboard renders it (#8538).
      expect(row?.querySelector(".unset-shortcut")?.textContent).toBe("Not set");
      expect(document.body.textContent).not.toContain("Unbound");
    });
  });

  it("labels Find in terminal as a terminal-scoped action", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const row = document.querySelector('[data-testid="shortcut-row-find-in-terminal"]');
    expect(row?.querySelector(".shortcut-row__scope")?.textContent).toBe("Terminal tabs");
  });

  it("renders an 'Edit shortcuts' action that links to the editor", () => {
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const edit = document.querySelector('[data-testid="shortcuts-overlay-edit"]');
    expect(edit).not.toBeNull();
    expect(edit?.textContent).toContain("Edit shortcuts");
  });

  it("deep-links to the Keyboard settings category and closes the overlay on Edit", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    const onOpenChange = vi.fn();
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={onOpenChange} />);
    });

    const edit = document.querySelector('[data-testid="shortcuts-overlay-edit"]') as HTMLElement;
    act(() => {
      edit.click();
    });

    // The overlay's search goes along (#9143); here it is empty.
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "keyboard", shortcutSearch: "" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("calls onOpenChange when close button is clicked", () => {
    const onOpenChange = vi.fn();
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={onOpenChange} />);
    });
    const closeBtn = document.querySelector('[data-testid="modal-close"]') as HTMLElement;
    act(() => {
      closeBtn.click();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  describe.each([
    {
      platform: "macOS",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15",
      sidebar: "Cmd+B",
      newTabGroup: "Shift+Cmd+T",
      primary: "Cmd",
      ctrlAltJ: "Ctrl+Option+J",
      releaseChord: "Ctrl+Option+Shift",
    },
    {
      platform: "Windows",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      sidebar: "Ctrl+Shift+B",
      newTabGroup: "Ctrl+Shift+T",
      primary: "Ctrl",
      ctrlAltJ: "Ctrl+Alt+J",
      releaseChord: "Ctrl+Shift+Alt",
    },
    {
      platform: "Linux",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
      sidebar: "Ctrl+Shift+B",
      newTabGroup: "Ctrl+Shift+T",
      primary: "Ctrl",
      ctrlAltJ: "Ctrl+Alt+J",
      releaseChord: "Ctrl+Shift+Alt",
    },
  ])(
    "on $platform (#4711)",
    ({ userAgent, sidebar, newTabGroup, primary, ctrlAltJ, releaseChord }) => {
      beforeEach(() => {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
      });
      afterEach(() => {
        vi.restoreAllMocks();
        clearOverrides();
      });

      function cells(action: string): string[] {
        return Array.from(
          document.querySelectorAll(`[data-testid="shortcut-row-${action}"] td`),
          (td) => td.textContent ?? ""
        );
      }

      it("renders one binding column with the platform's bindings, letters upper-cased", () => {
        act(() => {
          root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
        });
        const row = document.querySelector('[data-testid="shortcut-row-toggle-sidebar"]');
        expect(row?.querySelectorAll("td")).toHaveLength(2);
        expect(row?.querySelectorAll("kbd")).toHaveLength(1);
        expect(cells("toggle-sidebar")[1]).toBe(sidebar);
        expect(cells("new-tab-group")[1]).toBe(newTabGroup);
        expect(cells("toggle-sidebar")[1].startsWith(primary)).toBe(true);
      });

      it("shows a user override in place of the platform default", () => {
        setOverride("toggle-sidebar", { key: "j", ctrl: true, alt: true });
        act(() => {
          root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
        });
        expect(cells("toggle-sidebar")[1]).toBe(ctrlAltJ);
      });

      it("lists the remote-desktop release chord (#4524)", () => {
        seedSettings({ experimentalFeaturesEnabled: true });
        act(() => {
          root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
        });
        const kbds = Array.from(
          document.querySelectorAll(`[data-testid="shortcut-row-${RELEASE_CHORD_ACTION}"] kbd`),
          (k) => k.textContent
        );
        expect(kbds).toEqual([releaseChord]);
      });
    }
  );

  describe("remote-desktop release chord (#4524)", () => {
    // The Remote desktop group is listed only while VNC/RDP are ungated (#5365).
    beforeEach(() => seedSettings({ experimentalFeaturesEnabled: true }));
    afterEach(() => clearOverrides());

    function row(): HTMLElement | null {
      return document.querySelector(`[data-testid="shortcut-row-${RELEASE_CHORD_ACTION}"]`);
    }

    it("lists the release chord under Remote desktop with its default", () => {
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      expect(document.body.textContent).toContain("Remote desktop");
      const r = row();
      expect(r?.textContent).toContain("Release remote desktop keyboard");
      expect(r?.textContent).toContain("Focused remote desktop");
      const keys = Array.from(r?.querySelectorAll("kbd") ?? []).map((k) => k.textContent);
      expect(keys).toEqual(["Ctrl+Shift+Alt"]);
    });

    it("shows a rebound chord for the current platform", () => {
      setOverride(RELEASE_CHORD_ACTION, { key: "", ctrl: true, alt: true });
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      const keys = Array.from(row()?.querySelectorAll("kbd") ?? []).map((k) => k.textContent);
      expect(keys).toEqual(["Ctrl+Alt"]);
    });
  });

  describe("experimental gate (#5365)", () => {
    afterEach(() => clearOverrides());

    function releaseRow(): HTMLElement | null {
      return document.querySelector(`[data-testid="shortcut-row-${RELEASE_CHORD_ACTION}"]`);
    }

    function groupTitles(): string[] {
      return Array.from(document.querySelectorAll(".shortcut-group__label"), (el) =>
        (el.textContent ?? "").trim()
      );
    }

    it("hides the Remote desktop group while experimental features are off", () => {
      seedSettings({ experimentalFeaturesEnabled: false });
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      expect(releaseRow()).toBeNull();
      expect(groupTitles()).not.toContain("Remote desktop");
      // Other groups are unaffected.
      expect(document.querySelector('[data-testid="shortcut-row-toggle-sidebar"]')).not.toBeNull();
    });

    it("lists the Remote desktop group while experimental features are on", () => {
      seedSettings({ experimentalFeaturesEnabled: true });
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      expect(releaseRow()).not.toBeNull();
      expect(groupTitles()).toContain("Remote desktop");
    });

    it("keeps a hidden override and shows it once the gate turns on", () => {
      setOverride(RELEASE_CHORD_ACTION, { key: "", ctrl: true, alt: true });
      seedSettings({ experimentalFeaturesEnabled: false });
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      expect(releaseRow()).toBeNull();

      act(() => seedSettings({ experimentalFeaturesEnabled: true }));
      const keys = Array.from(releaseRow()?.querySelectorAll("kbd") ?? []).map(
        (k) => k.textContent
      );
      expect(keys).toEqual(["Ctrl+Alt"]);
    });
  });

  describe("landmark focus cycling (#4773)", () => {
    afterEach(() => clearOverrides());

    function kbds(action: string): (string | null)[] {
      return Array.from(
        document.querySelectorAll(`[data-testid="shortcut-row-${action}"] kbd`),
        (k) => k.textContent
      );
    }

    it("lists the F6 / Shift+F6 region shortcuts", () => {
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      const next = document.querySelector('[data-testid="shortcut-row-focus-next-region"]');
      const prev = document.querySelector('[data-testid="shortcut-row-focus-prev-region"]');
      expect(next?.textContent).toContain("Focus next region");
      expect(prev?.textContent).toContain("Focus previous region");
      // One row each, the key that also works in a terminal beside the bare one (#6478).
      expect(kbds("focus-next-region")).toEqual(["F6", "Ctrl+F6"]);
      expect(kbds("focus-prev-region")).toEqual(["Shift+F6", "Ctrl+Shift+F6"]);
    });

    it("marks the key that works in a terminal, and the row works everywhere", () => {
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      const row = document.querySelector('[data-testid="shortcut-row-focus-next-region"]');
      expect(row?.querySelector(".shortcut-row__scope")).toBeNull();
      expect(
        row?.querySelector('[data-testid="shortcut-key-focus-next-region"]')?.textContent
      ).toBe("F6");
      expect(
        row?.querySelector('[data-testid="shortcut-key-focus-next-region-anywhere"]')?.textContent
      ).toBe("Ctrl+F6 in terminals");
    });

    it("shows a user override instead of the default", () => {
      setOverride("focus-next-region", { key: "F7" });
      act(() => {
        root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
      });
      expect(kbds("focus-next-region")).toEqual(["F7", "Ctrl+F6"]);
    });
  });
});
