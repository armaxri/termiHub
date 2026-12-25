/**
 * The keyboard-shortcuts reference must be discoverable from a visible menu, not
 * only via a shortcut the user has to already know (#1353). These tests pin:
 *
 *  - a "Keyboard Shortcuts" item in the Settings wheel dropdown that opens the
 *    shortcuts overlay, and
 *  - inline accelerators rendered on the Settings-menu rows that have a binding
 *    (Settings, Keyboard Shortcuts), using the same effective binding the
 *    overlay shows.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import { withTooltip } from "@/test/tooltip";
import { ActivityBar } from "./ActivityBar";
import { getByRole } from "@/test/accessibleRoles";

vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Open the Settings dropdown via keyboard and wait for the portalled content. */
async function openSettingsMenu(): Promise<void> {
  const trigger = container.querySelector<HTMLButtonElement>(
    '[data-testid="activity-bar-settings"]'
  )!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (
    let i = 0;
    i < 20 && !document.querySelector('[data-testid="settings-menu-shortcuts"]');
    i++
  ) {
    await act(async () => {
      await nextFrame();
    });
  }
}

function render(): void {
  act(() => {
    root.render(withTooltip(<ActivityBar />));
  });
}

describe("ActivityBar Settings menu — shortcuts discoverability (#1353)", () => {
  it("offers a Keyboard Shortcuts item that opens the shortcuts overlay", async () => {
    render();
    await openSettingsMenu();

    const item = document.querySelector<HTMLElement>('[data-testid="settings-menu-shortcuts"]');
    expect(item).not.toBeNull();
    expect(useAppStore.getState().shortcutsOverlayOpen).toBe(false);

    await act(async () => {
      item!.click();
    });
    expect(useAppStore.getState().shortcutsOverlayOpen).toBe(true);
  });

  it("renders the show-shortcuts accelerator on the Keyboard Shortcuts row", async () => {
    render();
    await openSettingsMenu();

    const item = document.querySelector<HTMLElement>('[data-testid="settings-menu-shortcuts"]')!;
    const accel = getActionAccelerator("show-shortcuts")!;
    expect(accel).toBeTruthy();
    expect(item.textContent).toContain(accel);
  });

  it("renders the open-settings accelerator on the Settings row", async () => {
    render();
    await openSettingsMenu();

    const item = document.querySelector<HTMLElement>('[data-testid="settings-menu-open"]')!;
    const accel = getActionAccelerator("open-settings")!;
    expect(accel).toBeTruthy();
    expect(item.textContent).toContain(accel);
    // The row carries the action's name with its key (#8743).
    expect(item.textContent).toContain("Open settings");
  });
});

describe("ActivityBar Settings menu — command palette discoverability (#7199)", () => {
  it("offers an Open command palette… item that opens the palette", async () => {
    render();
    await openSettingsMenu();

    const item = document.querySelector<HTMLElement>(
      '[data-testid="settings-menu-command-palette"]'
    );
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("Open command palette…");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);

    await act(async () => {
      item!.click();
    });
    expect(useAppStore.getState().commandPaletteOpen).toBe(true);
  });

  it("renders the palette's live accelerator on its row", async () => {
    render();
    await openSettingsMenu();

    const item = document.querySelector<HTMLElement>(
      '[data-testid="settings-menu-command-palette"]'
    )!;
    const accel = getActionAccelerator("command-palette")!;
    expect(accel).toBeTruthy();
    expect(item.textContent).toContain(accel);
  });
});

describe("ActivityBar Settings menu — no import/export entries (#5195)", () => {
  it("leaves imports and exports to Settings → Import & Migration", async () => {
    render();
    await openSettingsMenu();

    expect(document.querySelector('[data-testid="settings-menu-open"]')).not.toBeNull();
    for (const testid of [
      "settings-menu-import",
      "settings-menu-import-mobaxterm",
      "settings-menu-export",
    ]) {
      expect(document.querySelector(`[data-testid="${testid}"]`)).toBeNull();
    }
    expect(document.body.textContent).not.toContain("Import Connections");
    expect(document.body.textContent).not.toContain("Export Connections");
  });
});

describe("ActivityBar landmark (#4351)", () => {
  it("is a navigation landmark labelled 'Activity bar'", () => {
    render();
    const nav = getByRole("navigation", "Activity bar", container);
    expect(nav.classList.contains("activity-bar")).toBe(true);
  });

  it("keeps the landmark in the horizontal (top) layout", () => {
    act(() => {
      root.render(withTooltip(<ActivityBar horizontal />));
    });
    expect(getByRole("navigation", "Activity bar", container)).not.toBeNull();
  });
});
