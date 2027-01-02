/**
 * Settings' no-results state (#10101): every button leads somewhere that lists
 * something for the search. The command palette is offered only when it would
 * list something, a host gets the palette's own Connect and Save buttons, and
 * there is no "Browse keyboard shortcuts" (the Keyboard search matches names
 * the way Settings does, so it would be empty too). It shares the palette's
 * no-match look: the ways on, then a quiet Clear search last.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { sshConn } from "@/test/commandPaletteHarness";
import { SettingsNoResults, type SettingsNoResultsProps } from "./SettingsNoResults";

const { connectSaved } = vi.hoisted(() => ({
  connectSaved: vi.fn((..._args: unknown[]) => Promise.resolve()),
}));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSaved }),
}));

setupConnectionsRegion();

let container: HTMLDivElement;
let root: Root;
const onClear = vi.fn();
const onOpenPalette = vi.fn();

async function render(props: Partial<SettingsNoResultsProps> & { query: string }) {
  await act(async () => {
    root.render(
      withTooltip(React.createElement(SettingsNoResults, { onClear, onOpenPalette, ...props }))
    );
  });
  await flushAsync();
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const buttonIds = () =>
  Array.from(container.querySelectorAll('[data-testid="settings-no-results"] button'), (b) =>
    b.getAttribute("data-testid")
  );

describe("SettingsNoResults (#10101)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
    seedConnectionsRegion({
      connections: [sshConn("c1", "Production Server", "prod.example.com")],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers only Clear search for a search nothing else finds either", async () => {
    await render({ query: "zzz" });
    expect(byTestId("settings-no-results")?.textContent).toContain("“zzz”");
    expect(buttonIds()).toEqual(["settings-no-results-clear"]);
    expect(byTestId("settings-no-results-shortcuts")).toBeNull();
    expect(byTestId("settings-no-results-palette")).toBeNull();
  });

  it("offers the palette, search typed in, when it would list something", async () => {
    await render({ query: "Production Server" });
    const palette = byTestId("settings-no-results-palette");
    expect(palette?.textContent).toBe("Search the command palette for “Production Server”");
    expect(buttonIds()).toEqual(["settings-no-results-palette", "settings-no-results-clear"]);
    act(() => palette?.click());
    expect(onOpenPalette).toHaveBeenCalledTimes(1);
  });

  it("offers the palette's Connect and Save for a host nothing lists", async () => {
    await render({ query: "admin@db01.example.com" });
    expect(byTestId("settings-no-results-host-connect")?.textContent).toBe(
      "Connect to admin@db01.example.com"
    );
    expect(buttonIds()).toEqual([
      "settings-no-results-host-connect",
      "settings-no-results-host-save",
      "settings-no-results-clear",
    ]);
    expect(byTestId("settings-no-results")?.textContent).toContain(
      "Not saved yet. Connect once, or save it."
    );
    act(() => byTestId("settings-no-results-host-connect")?.click());
    expect(connectSaved).toHaveBeenCalledTimes(1);
  });

  it("keeps Show what you changed before Clear search", async () => {
    const onShowChanged = vi.fn();
    await render({ query: "zzz", changedCount: 2, onShowChanged });
    expect(buttonIds()).toEqual(["settings-no-results-changed", "settings-no-results-clear"]);
    expect(byTestId("settings-no-results-changed")?.textContent).toBe("Show what you changed (2)");
  });

  it("uses the palette's no-match look: Clear search a quiet link, last", async () => {
    await render({ query: "zzz" });
    const empty = byTestId("settings-no-results");
    expect(empty?.classList.contains("search-no-match")).toBe(true);
    expect(byTestId("settings-no-results-clear")?.className).toContain("ui-btn--link");
  });

  it("offers neither the palette nor a host under the changed filter", async () => {
    await render({ query: "changed", changedOnly: true });
    expect(buttonIds()).toEqual(["settings-no-results-clear"]);
    expect(byTestId("settings-no-results")?.textContent).toContain(
      "Every setting is at its default."
    );
  });
});
