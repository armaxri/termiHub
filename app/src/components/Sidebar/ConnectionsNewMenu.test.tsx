/**
 * The Connections toolbar's one "New ▾" menu (#5848): a labelled
 * trigger whose entries name what they create, in place of three bare icons.
 * It is an action of the shared `SidebarToolbar` (#8144).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { openConnectionsNewMenu, pickConnectionsNewMenuItem } from "@/test/connectionsNewMenu";
import { connectionsNewAction } from "./ConnectionsNewMenu";
import type { LocalShellChoices } from "@/utils/localShellChoices";
import { SidebarToolbar } from "./SidebarToolbar";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const SHELLS: LocalShellChoices = {
  choices: [
    { key: "zsh", shell: { shell: "zsh" }, name: "Zsh", isDefault: true, wsl: false },
    { key: "fish", shell: { shell: "fish" }, name: "Fish", isDefault: false, wsl: false },
    {
      key: "wsl:Ubuntu",
      shell: { shell: "wsl:Ubuntu" },
      name: "WSL: Ubuntu",
      isDefault: false,
      wsl: true,
    },
  ],
  detection: "done",
  detectionError: null,
  wslUnreadable: null,
};

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Open New ▾ ▸ New terminal. */
async function openTerminalSubmenu(): Promise<void> {
  await openConnectionsNewMenu();
  const trigger = document.querySelector<HTMLElement>(
    '[data-testid="connection-list-new-terminal"]'
  );
  if (!trigger) throw new Error("no New terminal row");
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  for (let i = 0; i < 20; i++) {
    if (document.querySelector('[data-testid="connection-list-new-terminal-menu"]')) return;
    await act(async () => {
      await Promise.resolve();
      await nextFrame();
    });
  }
}

function render(shellChoices: LocalShellChoices = SHELLS, lockedReason: string | null = null) {
  const handlers = {
    onNewConnection: vi.fn(),
    onNewFolder: vi.fn(),
    onNewTerminal: vi.fn(),
    shellChoices,
    lockedReason,
  };
  act(() =>
    root.render(
      withTooltip(
        <SidebarToolbar
          aria-label="Connection actions"
          actions={[connectionsNewAction(handlers)]}
        />
      )
    )
  );
  return handlers;
}

describe("ConnectionsNewMenu (#5848)", () => {
  it("shows one labelled 'New' trigger", () => {
    render();
    const trigger = container.querySelector('[data-testid="connection-list-new-menu"]');
    expect(trigger?.textContent).toBe("New");
    expect(trigger?.getAttribute("aria-label")).toBe("New");
    expect(trigger?.getAttribute("aria-haspopup")).toBe("menu");
    // The toolbar's invisible measuring copy holds disabled, unnamed buttons.
    expect(container.querySelectorAll("button:not([disabled])")).toHaveLength(1);
  });

  it("lists text entries for connection, folder and terminal (#8178, #8845)", async () => {
    render();
    await openConnectionsNewMenu();
    const rows = Array.from(document.querySelectorAll('[role="menuitem"]'), (el) => [
      el.getAttribute("data-testid"),
      el.textContent,
    ]);
    expect(rows).toEqual([
      ["connection-list-new-connection", "New connection"],
      ["connection-list-new-folder", "New folder"],
      ["connection-list-new-terminal", "New terminal"],
    ]);
  });

  it("New terminal lists the shell choices, the default marked (#8845)", async () => {
    render();
    await openTerminalSubmenu();
    const sub = document.querySelector('[data-testid="connection-list-new-terminal-menu"]');
    const rows = Array.from(sub?.querySelectorAll('[role="menuitem"]') ?? [], (el) => [
      el.getAttribute("data-testid"),
      el.textContent,
    ]);
    expect(rows).toEqual([
      ["connection-list-new-shell-zsh", "Zsh (default)"],
      ["connection-list-new-shell-fish", "Fish"],
      ["connection-list-new-shell-wsl:Ubuntu", "WSL: Ubuntu"],
      ["connection-list-new-shell-choose-default", "Choose default shell…"],
    ]);
  });

  it("choosing a shell opens it (#8845)", async () => {
    const handlers = render();
    await openTerminalSubmenu();
    const row = document.querySelector<HTMLElement>(
      '[data-testid="connection-list-new-shell-wsl:Ubuntu"]'
    );
    await act(async () => {
      row?.focus();
      row?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(handlers.onNewTerminal).toHaveBeenCalledWith(SHELLS.choices[2]);
  });

  it("says when the WSL distributions could not be read (#8845)", async () => {
    render({
      ...SHELLS,
      choices: SHELLS.choices.slice(0, 1),
      wslUnreadable: "wsl.exe did not answer",
    });
    await openTerminalSubmenu();
    const row = document.querySelector('[data-testid="connection-list-new-shell-wsl-unreadable"]');
    // The label, then the known reason the row is described by (#10269).
    expect(row?.textContent).toBe(
      "WSL distributions could not be read" +
        "termiHub couldn't list your WSL distributions: wsl.exe did not answer. " +
        "Check that WSL works (run wsl --status), then open the menu again."
    );
    expect(row?.getAttribute("aria-disabled")).toBe("true");
  });

  it.each([
    ["pending", "empty", "Looking for shells…"],
    ["done", "empty", "No other shells found"],
    ["failed", "failed", "Couldn't look for shellsbackend gone. Open the menu again to retry."],
  ] as const)(
    "an empty list (%s) opens to one disabled row that says why (#8979, #10269)",
    async (detection, row, text) => {
      render({ choices: [], detection, detectionError: "backend gone", wslUnreadable: null });
      await openTerminalSubmenu();
      const sub = document.querySelector('[data-testid="connection-list-new-terminal-menu"]');
      const rows = Array.from(sub?.querySelectorAll('[role="menuitem"]') ?? []);
      expect(rows.map((el) => [el.getAttribute("data-testid"), el.textContent])).toEqual([
        [`connection-list-new-shell-${row}`, text],
        ["connection-list-new-shell-choose-default", "Choose default shell…"],
      ]);
      expect(rows[0].getAttribute("aria-disabled")).toBe("true");
    }
  );

  it("runs each entry's action", async () => {
    const handlers = render();
    await pickConnectionsNewMenuItem("connection-list-new-connection");
    expect(handlers.onNewConnection).toHaveBeenCalledTimes(1);
  });

  it("opens the folder input only once the menu has closed", async () => {
    const handlers = render();
    await pickConnectionsNewMenuItem("connection-list-new-folder");
    expect(handlers.onNewFolder).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="connection-list-new-menu-content"]')).toBeNull();
  });

  it("with the connections locked, says why New connection and New folder are off (#9368)", async () => {
    const reason =
      "Your connections were saved by a newer termiHub. Get the latest version to add more.";
    const handlers = render(SHELLS, reason);
    await openConnectionsNewMenu();
    for (const id of ["connection-list-new-connection", "connection-list-new-folder"]) {
      const row = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      expect(row.getAttribute("aria-disabled")).toBe("true");
      expect(row.textContent).toContain(reason);
    }
    // New terminal needs no saved file and stays on.
    expect(
      document
        .querySelector('[data-testid="connection-list-new-terminal"]')
        ?.getAttribute("aria-disabled")
    ).toBeNull();
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="connection-list-new-connection"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(handlers.onNewConnection).not.toHaveBeenCalled();
  });
});
