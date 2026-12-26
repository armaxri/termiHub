/**
 * The tab bar's split new-terminal control (#8845): "+" opens the default
 * shell, "▾" lists the local shell choices and opens the chosen one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useLocalShellSources } from "@/store/localShellChoices";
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
    useLocalShellSources.setState({ shells: null, wsl: null });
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
    ]);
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
});
