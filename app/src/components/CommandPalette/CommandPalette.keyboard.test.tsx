/**
 * Command palette tests (#1484), keyboard: Enter runs or connects and closes, arrows, Escape,
 * focus after a Show command, and the WAI-ARIA combobox pattern.
 *
 * The connect flow itself is covered by useConnectSavedConnection's own tests;
 * here it is mocked so the palette's wiring is verified in isolation.
 */
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import {
  activeLabel,
  getInput,
  keydown,
  setStore,
  setupCommandPalette,
  typeInto,
} from "@/test/commandPaletteHarness";

const { connectSpy } = vi.hoisted(() => ({
  connectSpy: vi.fn((_connection: unknown) => Promise.resolve()),
}));

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSpy }),
}));

setupCommandPalette();

describe("CommandPalette", () => {
  it("runs the highlighted command on Enter and closes", () => {
    const addLocalShellTab = vi.fn(() => "tab-1");
    setStore({ addLocalShellTab });
    typeInto("new terminal");
    keydown("Enter");
    expect(addLocalShellTab).toHaveBeenCalledWith();
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it("moves focus into the view a Show command opens, not back to the terminal (#7171)", async () => {
    const shell = document.createElement("div");
    shell.innerHTML =
      '<aside class="sidebar" data-view="files"><input aria-label="Filter files" /></aside>' +
      '<main class="terminal-view"><textarea class="xterm-helper-textarea"></textarea></main>';
    document.body.appendChild(shell);
    try {
      typeInto("show file browser");
      expect(activeLabel()).toBe("Show file browser");
      keydown("Enter");
      await vi.waitFor(() => {
        expect(document.activeElement?.getAttribute("aria-label")).toBe("Filter files");
      });
      expect(useAppStore.getState().sidebarView).toBe("files");
      // The palette's close does not pull focus back afterwards.
      await flushAsync();
      await flushAsync();
      expect(shell.querySelector("aside.sidebar")?.contains(document.activeElement)).toBe(true);
    } finally {
      shell.remove();
    }
  });

  it("connects the highlighted connection on Enter and closes", () => {
    typeInto("production");
    keydown("Enter");
    expect(connectSpy).toHaveBeenCalledOnce();
    expect(connectSpy.mock.calls[0][0]).toMatchObject({ id: "c1", name: "Production Server" });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("does nothing on Alt+Enter on a command row, rather than running it (#9224)", () => {
    const addLocalShellTab = vi.fn(() => "tab-1");
    setStore({ addLocalShellTab });
    typeInto("new terminal");
    keydown("Enter", { altKey: true });
    expect(addLocalShellTab).not.toHaveBeenCalled();
    expect(useAppStore.getState().commandPaletteOpen).toBe(true);
  });

  it("moves the selection with the arrow keys", () => {
    // Empty query lists commands first; the first command is initially active.
    const firstActive = activeLabel();
    keydown("ArrowDown");
    expect(activeLabel()).not.toBe(firstActive);
  });

  it("pages through the long list with Page Up / Page Down, stopping at the ends (#9918)", () => {
    const options = () => Array.from(document.querySelectorAll('[role="option"]'));
    const activeAt = () => options().findIndex((o) => o.getAttribute("aria-selected") === "true");
    expect(options().length).toBeGreaterThan(20);
    keydown("Home");
    // jsdom lays nothing out, so a page is the fallback of ten rows.
    keydown("PageDown");
    expect(activeAt()).toBe(10);
    keydown("PageUp");
    expect(activeAt()).toBe(0);
    keydown("PageUp");
    expect(activeAt()).toBe(0);
    keydown("End");
    keydown("PageDown");
    expect(activeAt()).toBe(options().length - 1);
  });

  it("closes on Escape", () => {
    keydown("Escape");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("opens top-anchored, so the search field stays put while typing (#8733)", () => {
    const dialog = document.querySelector('[data-testid="command-palette"]');
    expect(dialog?.classList.contains("ui-modal--top")).toBe(true);
  });

  it("does not run a disabled context command on Enter and keeps the palette open", () => {
    typeInto("close tab");
    keydown("Home");
    expect(activeLabel()).toBe("Close tab");
    keydown("Enter");
    expect(useAppStore.getState().commandPaletteOpen).toBe(true);
  });

  it("runs a blocked command's way on on Enter and closes (#10258)", () => {
    const openSettingsTab = vi.fn();
    setStore({ openSettingsTab });
    typeInto("go to previous command");
    keydown("Home");
    expect(activeLabel()).toBe("Go to previous command");
    // A screen reader hears why it is off, and what Enter does instead.
    expect(
      document.querySelector('[data-testid="command-palette-unavailable"]')?.textContent
    ).toMatch(
      /^Go to previous command: This shell sends no command marks\..*Enter: open settings$/
    );
    keydown("Enter");
    expect(openSettingsTab).toHaveBeenCalledWith(expect.objectContaining({ category: "terminal" }));
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("runs a blocked command's way on on click (#10258)", () => {
    const openSettingsTab = vi.fn();
    setStore({ openSettingsTab });
    typeInto("go to previous command");
    act(() => {
      document
        .querySelector<HTMLElement>(
          '[data-testid="command-palette-item-command:jump-prev-prompt"]'
        )!
        .click();
    });
    expect(openSettingsTab).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("runs an available context command on Enter and closes", () => {
    // Give the active panel a focused terminal so Find in terminal has a target.
    act(() => {
      const id = useAppStore
        .getState()
        .addTab("Shell", "local", undefined, { contentType: "terminal" });
      const panel = getAllLeaves(layoutState().rootPanel).find((p) =>
        p.tabs.some((t) => t.id === id)
      )!;
      useAppStore.getState().setActivePanel(panel.id);
      useAppStore.getState().setActiveTab(id, panel.id);
    });
    const openSpy = vi.spyOn(useAppStore.getState(), "openTerminalSearch");

    typeInto("find in terminal");
    expect(activeLabel()).toBe("Find in terminal");
    keydown("Enter");

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  describe("WAI-ARIA combobox pattern (#4330)", () => {
    function listbox(): HTMLElement {
      const el = document.querySelector<HTMLElement>('[role="listbox"]');
      if (!el) throw new Error("listbox not found");
      return el;
    }
    function selectedOption(): HTMLElement | null {
      return document.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    }

    it("points aria-controls at the listbox and reports it expanded while results show", () => {
      const input = getInput();
      expect(input.getAttribute("role")).toBe("combobox");
      expect(input.getAttribute("aria-autocomplete")).toBe("list");
      expect(input.getAttribute("aria-controls")).toBe(listbox().id);
      expect(input.getAttribute("aria-expanded")).toBe("true");
    });

    it("reports collapsed (not a hard-coded true) when nothing matches", () => {
      typeInto("zzzznomatch");
      expect(getInput().getAttribute("aria-expanded")).toBe("false");
      expect(getInput().hasAttribute("aria-activedescendant")).toBe(false);
    });

    it("gives every option a unique, stable id", () => {
      const ids = Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.id);
      expect(ids.every((id) => id.length > 0)).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("points aria-activedescendant at the highlighted option and follows the arrow keys", () => {
      const first = selectedOption();
      expect(first).not.toBeNull();
      expect(getInput().getAttribute("aria-activedescendant")).toBe(first!.id);

      keydown("ArrowDown");
      const second = selectedOption();
      expect(second).not.toBeNull();
      expect(second!.id).not.toBe(first!.id);
      expect(getInput().getAttribute("aria-activedescendant")).toBe(second!.id);

      keydown("ArrowUp");
      expect(getInput().getAttribute("aria-activedescendant")).toBe(first!.id);
    });
  });
});
