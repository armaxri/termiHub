/**
 * Command palette tests (#1484), no-match fallbacks: the empty state, settings search and a new
 * connection to a typed host.
 *
 * The connect flow itself is covered by useConnectSavedConnection's own tests;
 * here it is mocked so the palette's wiring is verified in isolation.
 */
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { keydown, setupCommandPalette, typeInto } from "@/test/commandPaletteHarness";

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn(() => Promise.resolve()) }),
}));

setupCommandPalette();

describe("CommandPalette", () => {
  it("shows an empty state when nothing matches", () => {
    typeInto("zzzznomatch");
    expect(document.querySelector('[data-testid="command-palette-empty"]')).not.toBeNull();
  });
});

describe("settings in the palette (#6675)", () => {
  const optionKeys = () =>
    Array.from(document.querySelectorAll('[role="option"]'), (el) =>
      el.getAttribute("data-testid")?.replace("command-palette-item-", "")
    );
  const row = (key: string) =>
    document.querySelector<HTMLElement>(`[data-testid="command-palette-item-${key}"]`);
  const empty = () => document.querySelector('[data-testid="command-palette-empty"]');
  const searchSettings = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="command-palette-search-settings"]');

  it("finds a setting by its label, with its page, ranked in with the rest", () => {
    typeInto("scrollback");
    const setting = row("setting:scrollbackBuffer");
    expect(setting?.textContent).toContain("Scrollback buffer");
    expect(setting?.textContent).toContain("Terminal");
    expect(setting?.querySelector(".command-palette__type")?.textContent).toBe("Setting");
    // One ranked list (#8536): no part of their own.
    expect(document.querySelector('[data-testid="command-palette-section-settings"]')).toBeNull();
  });

  it("finds a setting by its keywords and description", () => {
    typeInto("pixels");
    expect(optionKeys()).toContain("setting:fontSize");
  });

  it("ranks a setting named the query above scattered-letter commands (#8536)", () => {
    typeInto("theme");
    const keys = optionKeys();
    expect(keys[0]).toBe("setting:theme");
    // A New service row only has t-h-e-m-e scattered: after every setting.
    const lastSetting = keys.reduce((last, k, i) => (k?.startsWith("setting:") ? i : last), -1);
    const firstNewService = keys.findIndex((k) => k?.startsWith("command:new-service-"));
    expect(firstNewService).toBeGreaterThan(lastSetting);
  });

  it("does not list settings while nothing is typed", () => {
    expect(optionKeys().some((k) => k?.startsWith("setting:"))).toBe(false);
  });

  it("leaves out an experimental setting while experimental features are off", () => {
    typeInto("Remembered RDP certificates");
    expect(row("setting:rdpTrustedCertificates")).toBeNull();
  });

  it("opens Settings on the setting's page and closes", () => {
    typeInto("scrollback buffer");
    act(() => {
      row("setting:scrollbackBuffer")!.click();
    });
    const state = useAppStore.getState();
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.pendingSettingsCategory).toBe("terminal");
    const tabs = getAllLeaves(layoutState().rootPanel).flatMap((leaf) => leaf.tabs);
    expect(tabs.some((tab) => tab.contentType === "settings")).toBe(true);
  });

  it("names what was searched when nothing matches, without the shortcut hint", () => {
    typeInto("zzzz-nothing-matches-this");
    expect(empty()?.textContent).toContain("No results match “zzzz-nothing-matches-this”.");
    expect(empty()?.textContent).not.toContain("Open this list any time");
  });

  it("offers to search Settings for what found nothing", () => {
    typeInto("zzzz-nothing");
    expect(searchSettings()?.textContent).toBe("Search settings for “zzzz-nothing”");
    act(() => {
      searchSettings()!.click();
    });
    const state = useAppStore.getState();
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.pendingSettingsSearch).toBe("zzzz-nothing");
  });

  it("searches Settings on Enter when nothing matches", () => {
    typeInto("  zzzz-nothing  ");
    keydown("Enter");
    const state = useAppStore.getState();
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.pendingSettingsSearch).toBe("zzzz-nothing");
  });
});

describe("a new connection to a host that found nothing (#6685)", () => {
  const newConnection = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="command-palette-new-connection"]');
  const editorTabs = () =>
    getAllLeaves(layoutState().rootPanel)
      .flatMap((leaf) => leaf.tabs)
      .filter((tab) => tab.contentType === "connection-editor");

  it("offers a new connection to a host name, before the settings search", () => {
    typeInto("db01.example.com");
    expect(newConnection()?.textContent).toBe("New connection to db01.example.com…");
    const buttons = Array.from(
      document.querySelectorAll('[data-testid="command-palette-empty"] button'),
      (b) => b.getAttribute("data-testid")
    );
    expect(buttons).toEqual(["command-palette-new-connection", "command-palette-search-settings"]);
  });

  it("opens the connection editor with the host filled in and closes", () => {
    typeInto("db01.example.com");
    act(() => {
      newConnection()!.click();
    });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    const [tab] = editorTabs();
    expect(tab?.connectionEditorMeta).toMatchObject({
      connectionId: "new",
      prefill: { type: "ssh", config: { host: "db01.example.com" } },
    });
  });

  it("fills in the user and port when they were typed, on Enter", () => {
    typeInto("admin@10.0.0.5:2222");
    keydown("Enter");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(useAppStore.getState().pendingSettingsSearch ?? null).toBeNull();
    expect(editorTabs()[0]?.connectionEditorMeta?.prefill).toEqual({
      type: "ssh",
      config: { host: "10.0.0.5", port: 2222, username: "admin" },
    });
  });

  it("does not offer a connection to a plain word", () => {
    typeInto("zzzz-nothing");
    expect(newConnection()).toBeNull();
    keydown("Enter");
    expect(useAppStore.getState().pendingSettingsSearch).toBe("zzzz-nothing");
    expect(editorTabs()).toHaveLength(0);
  });

  it("does not offer a connection while something matches", () => {
    typeInto("prod.example.com");
    expect(document.querySelector('[data-testid="command-palette-empty"]')).toBeNull();
    expect(newConnection()).toBeNull();
  });
});
