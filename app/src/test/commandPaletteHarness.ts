/**
 * Shared setup for the command palette's component tests (#7975): mounts
 * `CommandPalette` over a seeded store and connections region, and drives it
 * through its search field.
 *
 * Each test file still declares its own `vi.mock` of
 * `useConnectSavedConnection`, because Vitest hoists mocks per file.
 */
import { vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import type { SavedConnection } from "@/types/connection";
import type { Automation } from "@/types/generated/Automation";
import { CommandPalette } from "@/components/CommandPalette/CommandPalette";
import { clearPaletteRecents } from "@/components/CommandPalette/paletteRecents";
import { withTooltip } from "@/test/tooltip";

/** A saved SSH connection with agent auth. */
export function sshConn(id: string, name: string, host: string): SavedConnection {
  return {
    id,
    name,
    folderId: null,
    config: { type: "ssh", config: { host, username: "user", authMethod: "agent" } },
  };
}

/** An automation with one send-command step, overridable per test. */
export function automation(id: string, name: string, over: Partial<Automation> = {}): Automation {
  return {
    id,
    name,
    tags: [],
    steps: [{ kind: "send-command", command: "echo hi" }],
    triggers: [],
    createdAt: "2026-09-26T00:00:00Z",
    updatedAt: "2026-09-26T00:00:00Z",
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;

/**
 * Mount the palette and let its async mount work (the connections-region
 * subscription resolving and fanning its snapshot) settle inside `act()`.
 */
export async function render() {
  await act(async () => {
    // The app root's tooltip provider: an open tab's marks explain themselves
    // in the shared tooltip (#9751).
    root.render(withTooltip(React.createElement(CommandPalette)));
  });
  await flushAsync();
}

/** Unmount the palette and mount it again, e.g. after seeding a region. */
export async function remount() {
  act(() => {
    root.unmount();
  });
  root = createRoot(container);
  await render();
}

/** Update the store while the palette is mounted, flushing the re-render in `act()`. */
export function setStore(partial: Partial<ReturnType<typeof useAppStore.getState>>) {
  act(() => {
    useAppStore.setState(partial);
  });
}

/** The palette's search field. */
export function getInput(): HTMLInputElement {
  const el = document.querySelector<HTMLInputElement>('[data-testid="command-palette-input"]');
  if (!el) throw new Error("command palette input not found");
  return el;
}

/** Type a query into the search field. */
export function typeInto(value: string) {
  const input = getInput();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Press a key in the search field. */
export function keydown(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    getInput().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

/** The label of the highlighted option, if any. */
export function activeLabel(): string | null {
  return (
    document.querySelector('[role="option"][aria-selected="true"] .command-palette__label')
      ?.textContent ?? null
  );
}

/**
 * Register the per-test lifecycle: an open palette over the initial store, two
 * saved connections and no recents, mounted before each test and unmounted
 * after it. Call once at the top level of a test file.
 */
export function setupCommandPalette(): void {
  setupConnectionsRegion();

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    clearPaletteRecents();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      commandPaletteOpen: true,
    });
    seedConnectionsRegion({
      connections: [
        sshConn("c1", "Production Server", "prod.example.com"),
        sshConn("c2", "Staging Box", "staging.example.com"),
      ],
    });
    await render();
  }, 10000);

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
}
