/**
 * The tab bar's split new-terminal control (#8845): "+" opens the default
 * shell, "▾" lists the local shell choices and opens the chosen one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { refreshLocalShellSources, useLocalShellSources } from "@/store/localShellChoices";
import { detectAvailableShells } from "@/utils/shell-detection";
import type { ShellType } from "@/types/terminal";
import { listWslDistributions } from "@/services/api";
import { NewTerminalSplitButton } from "./NewTerminalSplitButton";

vi.mock("@/utils/shell-detection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/shell-detection")>()),
  detectAvailableShells: vi.fn().mockResolvedValue(["zsh", "fish"]),
}));
vi.mock("@/services/api", () => ({ listWslDistributions: vi.fn() }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function render(onNewTerminal = vi.fn()) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <NewTerminalSplitButton title="New terminal" onNewTerminal={onNewTerminal} />
      </TooltipProvider>
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return onNewTerminal;
}

async function openMenu(): Promise<void> {
  const trigger = container.querySelector<HTMLElement>(
    '[data-testid="terminal-view-new-terminal-menu"]'
  );
  await act(async () => {
    trigger?.focus();
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  for (let i = 0; i < 20; i++) {
    if (document.querySelector('[data-testid="terminal-view-new-terminal-menu-content"]')) break;
    await act(async () => {
      await Promise.resolve();
      await nextFrame();
    });
  }
}

const rows = () =>
  Array.from(
    document.querySelectorAll(
      '[data-testid="terminal-view-new-terminal-menu-content"] [role="menuitem"]'
    ),
    (el) => [el.getAttribute("data-testid"), el.textContent]
  );

describe("NewTerminalSplitButton (#8845)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState(), defaultShell: "zsh" });
    useLocalShellSources.setState({ shells: null, wsl: null, failed: false, error: null });
    vi.mocked(detectAvailableShells).mockResolvedValue(["zsh", "fish"]);
    vi.mocked(listWslDistributions).mockResolvedValue({
      state: "listed",
      distros: ["Ubuntu"],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("'+' still opens the default shell", async () => {
    const onNewTerminal = await render();
    const plus = container.querySelector<HTMLElement>('[data-testid="terminal-view-new-terminal"]');
    act(() => plus?.click());
    expect(onNewTerminal).toHaveBeenCalledTimes(1);
  });

  it("'▾' lists the detected shells, then the WSL distributions, the default marked", async () => {
    await render();
    await openMenu();
    expect(rows()).toEqual([
      ["terminal-view-shell-zsh", "Zsh (default)"],
      ["terminal-view-shell-fish", "Fish"],
      ["terminal-view-shell-wsl:Ubuntu", "WSL: Ubuntu"],
      ["terminal-view-shell-choose-default", "Choose default shell…"],
    ]);
  });

  it("ends with a route to the Default shell setting, after a separator (#9035)", async () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    await render();
    await openMenu();
    const content = document.querySelector(
      '[data-testid="terminal-view-new-terminal-menu-content"]'
    );
    const items = content?.querySelectorAll('[role="menuitem"], [role="separator"]') ?? [];
    const last = items[items.length - 1];
    expect(last?.getAttribute("data-testid")).toBe("terminal-view-shell-choose-default");
    expect(items[items.length - 2]?.getAttribute("role")).toBe("separator");
    await act(async () => {
      (last as HTMLElement).focus();
      last?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    for (let i = 0; i < 20 && openSettingsTab.mock.calls.length === 0; i++) {
      await act(async () => {
        await Promise.resolve();
        await nextFrame();
      });
    }
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "general",
      section: "default-shell",
    });
  });

  it("choosing a shell opens it", async () => {
    const addLocalShellTab = vi.fn(() => "tab");
    useAppStore.setState({ addLocalShellTab });
    await render();
    await openMenu();
    const row = document.querySelector<HTMLElement>(
      '[data-testid="terminal-view-shell-wsl:Ubuntu"]'
    );
    await act(async () => {
      row?.focus();
      row?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(addLocalShellTab).toHaveBeenCalledWith({ shell: { shell: "wsl:Ubuntu" } });
  });

  it("names the '▾' half for assistive tech", async () => {
    await render();
    const menu = container.querySelector('[data-testid="terminal-view-new-terminal-menu"]');
    expect(menu?.getAttribute("aria-label")).toBe("New terminal with another shell");
  });

  describe("an empty shell list (#8979)", () => {
    const menuRows = () =>
      Array.from(
        document.querySelectorAll(
          '[data-testid="terminal-view-new-terminal-menu-content"] [role="menuitem"]'
        )
      );

    /** A detection held in flight until the test lets it land. */
    function heldDetection(): () => Promise<void> {
      let land: (shells: ShellType[]) => void = () => {};
      vi.mocked(detectAvailableShells).mockReturnValue(
        new Promise((resolve) => {
          land = resolve;
        })
      );
      return async () => {
        await act(async () => {
          land([]);
          await Promise.resolve();
          await nextFrame();
        });
      };
    }

    it("says it is still looking while the first detection is in flight", async () => {
      const land = heldDetection();
      await render();
      await openMenu();
      expect(rows()).toEqual([
        ["terminal-view-shell-empty", "Looking for shells…"],
        ["terminal-view-shell-choose-default", "Choose default shell…"],
      ]);
      expect(menuRows()[0].getAttribute("aria-disabled")).toBe("true");
      await land();
    });

    it("says no shells were found when detection found none", async () => {
      vi.mocked(detectAvailableShells).mockResolvedValue([]);
      vi.mocked(listWslDistributions).mockResolvedValue({ state: "noneInstalled" });
      await render();
      await openMenu();
      expect(rows()).toEqual([
        ["terminal-view-shell-empty", "No other shells found"],
        ["terminal-view-shell-choose-default", "Choose default shell…"],
      ]);
      expect(menuRows()[0].getAttribute("aria-disabled")).toBe("true");
    });

    it("says the look failed, not that none were found or that it is still looking (#10269)", async () => {
      vi.mocked(detectAvailableShells).mockRejectedValue(new Error("backend gone"));
      await render();
      // The refresh on open fails again; let it settle.
      await openMenu();
      await act(async () => {
        await Promise.resolve();
        await nextFrame();
      });
      expect(useLocalShellSources.getState().failed).toBe(true);
      expect(useLocalShellSources.getState().error).toBe("backend gone");
      expect(rows().map(([testId]) => testId)).toEqual([
        "terminal-view-shell-failed",
        "terminal-view-shell-choose-default",
      ]);
      const failed = menuRows()[0];
      expect(failed.getAttribute("aria-disabled")).toBe("true");
      // The label, then the reason line the row is described by.
      expect(failed.textContent).toBe(
        "Couldn't look for shellsbackend gone. Open the menu again to retry."
      );
    });

    it("a new read after a failure looks again", async () => {
      useLocalShellSources.setState({ failed: true, error: "backend gone" });
      const land = heldDetection();
      refreshLocalShellSources();
      expect(useLocalShellSources.getState().failed).toBe(false);
      expect(useLocalShellSources.getState().error).toBeNull();
      await land();
    });
  });
});
