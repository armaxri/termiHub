/**
 * Command palette tests (#1484), no-match fallbacks: the empty state, settings search, a new
 * connection to a typed host, a blank new connection (#9223), and the one no-results
 * announcement (#9230).
 *
 * The connect flow itself is covered by useConnectSavedConnection's own tests;
 * here it is mocked so the palette's wiring is verified in isolation.
 */
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import {
  getInput,
  keydown,
  remount,
  setStore,
  setupCommandPalette,
  typeInto,
} from "@/test/commandPaletteHarness";

const { connectSaved } = vi.hoisted(() => ({
  connectSaved: vi.fn((..._args: unknown[]) => Promise.resolve()),
}));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSaved }),
}));

setupCommandPalette();

describe("CommandPalette", () => {
  it("shows an empty state when nothing matches", () => {
    typeInto("zzzznomatch");
    expect(document.querySelector('[data-testid="command-palette-empty"]')).not.toBeNull();
  });

  it("shares Settings' no-results look: Clear search a quiet link, last (#10101)", () => {
    typeInto("zzzznomatch");
    const empty = document.querySelector('[data-testid="command-palette-empty"]');
    expect(empty?.classList.contains("search-no-match")).toBe(true);
    const buttons = Array.from(empty?.querySelectorAll("button") ?? []);
    const last = buttons[buttons.length - 1];
    expect(last?.getAttribute("data-testid")).toBe("command-palette-clear-search");
    expect(last?.className).toContain("ui-btn--link");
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

  it("does not offer a Settings search that would find nothing too (#9223)", () => {
    typeInto("zzzz-nothing");
    expect(searchSettings()).toBeNull();
    expect(empty()?.textContent).toContain("Try fewer or other words.");
  });

  it("offers the Settings search when Settings finds what the palette did not (#9223)", () => {
    // A shortcut's name that no command carries: only Settings lists it.
    typeInto("Command palette");
    expect(searchSettings()?.textContent).toBe("Search settings for “Command palette”");
    act(() => {
      searchSettings()!.click();
    });
    const state = useAppStore.getState();
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.pendingSettingsSearch).toBe("Command palette");
  });

  it("searches Settings on Enter when that is the first way on (#9223)", () => {
    typeInto("  Command palette  ");
    keydown("Enter");
    const state = useAppStore.getState();
    expect(state.commandPaletteOpen).toBe(false);
    expect(state.pendingSettingsSearch).toBe("Command palette");
  });

  it("never sends Enter to a Settings page that finds nothing (#9223)", () => {
    typeInto("zzzz-nothing");
    keydown("Enter");
    expect(useAppStore.getState().pendingSettingsSearch ?? null).toBeNull();
  });
});

describe("a blank new connection for a search that found nothing (#9223)", () => {
  const blank = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="command-palette-blank-connection"]');
  const editorTabs = () =>
    getAllLeaves(layoutState().rootPanel)
      .flatMap((leaf) => leaf.tabs)
      .filter((tab) => tab.contentType === "connection-editor");

  it("offers New connection… for a word that is not a host", () => {
    typeInto("zzzz-nothing");
    expect(blank()?.textContent).toBe("New connection…");
    act(() => {
      blank()!.click();
    });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(editorTabs()[0]?.connectionEditorMeta).toMatchObject({ connectionId: "new" });
  });

  it("takes it on Enter when it is the only way on", () => {
    typeInto("zzzz-nothing");
    keydown("Enter");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(editorTabs()).toHaveLength(1);
  });

  it("lists it after the Settings search when that finds something", () => {
    typeInto("Command palette");
    const buttons = Array.from(
      document.querySelectorAll('[data-testid="command-palette-empty"] button'),
      (b) => b.getAttribute("data-testid")
    );
    expect(buttons).toEqual([
      "command-palette-search-settings",
      "command-palette-blank-connection",
      // The last, quiet action (#9474).
      "command-palette-clear-search",
    ]);
  });
});

describe("Settings hands its search to the palette (#9223)", () => {
  it("opens with the search typed in, read once", async () => {
    setStore({ commandPaletteOpen: false });
    act(() => {
      useAppStore.getState().openCommandPaletteWithQuery("zzzz-nothing");
    });
    expect(getInput().value).toBe("zzzz-nothing");
    expect(useAppStore.getState().pendingPaletteQuery).toBeNull();
    // The next plain open starts empty again.
    setStore({ commandPaletteOpen: false });
    act(() => {
      useAppStore.getState().setCommandPaletteOpen(true);
    });
    await remount();
    expect(getInput().value).toBe("");
  });
});

describe("no results is said once (#9230)", () => {
  const liveTexts = () =>
    Array.from(
      document.querySelectorAll('[aria-live="polite"], [role="status"], [role="alert"]'),
      (el) => el.textContent ?? ""
    ).filter((text) => text.includes("zzzz-nothing"));

  it("says the no-results line in the count region only", () => {
    typeInto("zzzz-nothing");
    expect(document.querySelector('[data-testid="command-palette-count"]')?.textContent).toBe(
      "No results match “zzzz-nothing”."
    );
    expect(liveTexts()).toEqual(["No results match “zzzz-nothing”."]);
  });
});

describe("a host that found nothing: Connect, then Save (#6685, #10100)", () => {
  const connectButton = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="command-palette-host-connect"]');
  const saveButton = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="command-palette-host-save"]');
  const empty = () => document.querySelector('[data-testid="command-palette-empty"]');
  const editorTabs = () =>
    getAllLeaves(layoutState().rootPanel)
      .flatMap((leaf) => leaf.tabs)
      .filter((tab) => tab.contentType === "connection-editor");

  it("offers Connect first and Save as new second, as the Connections search does", () => {
    typeInto("db01.example.com");
    expect(connectButton()?.textContent).toBe("Connect to db01.example.com");
    expect(saveButton()?.textContent).toBe("Save as new connection…");
    const buttons = Array.from(
      document.querySelectorAll('[data-testid="command-palette-empty"] button'),
      (b) => b.getAttribute("data-testid")
    );
    expect(buttons).toEqual([
      "command-palette-host-connect",
      "command-palette-host-save",
      "command-palette-clear-search",
    ]);
  });

  it("says what Connect does instead of 'Try fewer or other words'", () => {
    typeInto("db01.example.com");
    expect(empty()?.textContent).not.toContain("Try fewer or other words.");
    expect(empty()?.textContent).toContain("Not saved yet. Connect once, or save it.");
  });

  it("connects to the host on Enter and closes", () => {
    typeInto("admin@10.0.0.5:2222");
    keydown("Enter");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(connectSaved).toHaveBeenCalledTimes(1);
    expect(connectSaved.mock.calls[0][0]).toMatchObject({
      id: "",
      config: { type: "ssh", config: { host: "10.0.0.5", port: 2222, username: "admin" } },
    });
    expect(editorTabs()).toHaveLength(0);
  });

  it("opens the connection editor with the host filled in from Save as new", () => {
    typeInto("admin@10.0.0.5:2222");
    act(() => {
      saveButton()!.click();
    });
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    expect(editorTabs()[0]?.connectionEditorMeta).toMatchObject({
      connectionId: "new",
      prefill: { type: "ssh", config: { host: "10.0.0.5", port: 2222, username: "admin" } },
    });
  });

  it("does not offer a connection to a plain word as a host", () => {
    typeInto("zzzz-nothing");
    expect(connectButton()).toBeNull();
    expect(saveButton()).toBeNull();
    keydown("Enter");
    expect(connectSaved).not.toHaveBeenCalled();
    expect(editorTabs()[0]?.connectionEditorMeta?.prefill).toBeUndefined();
  });

  it("does not offer a connection while something matches", () => {
    typeInto("prod.example.com");
    expect(empty()).toBeNull();
    expect(connectButton()).toBeNull();
  });
});
