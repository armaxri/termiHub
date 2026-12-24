/**
 * SessionSettings: the session-lifecycle section (startup restore + Recent
 * Sessions history) split out of the old "General" category. These tests pin the
 * restore-mode dropdown value, the history toggles/limit and their function-updater
 * onChange, the Clear-History button's enabled/disabled gating on the live history
 * count, and `visibleFields` gating. Part of #2934.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Mock } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AppSettings } from "@/types/connection";
import type { SettingsUpdate } from "./GeneralSettings";
import { CLEAR_ACTION_LABELS } from "./clearActionLabels";

// Drive the two store reads (history count + clear action) through a configurable
// mock so the Clear-History gating can be exercised without a real bridge.
let mockHistoryLength = 0;
let mockPinnedCount = 0;
const clearSessionHistory = vi.fn((): Promise<void> => Promise.resolve());

interface FakeStoreState {
  sessionHistory: { pinned: boolean }[];
  clearSessionHistory: () => Promise<void>;
}

vi.mock("@/store/appStore", () => ({
  useAppStore: <T,>(selector: (s: FakeStoreState) => T): T =>
    selector({
      sessionHistory: Array.from({ length: mockHistoryLength }, (_, i) => ({
        pinned: i < mockPinnedCount,
      })),
      clearSessionHistory,
    }),
}));

interface FakeNetworkHistoryState {
  runs: unknown[];
  loaded: boolean;
  load: () => Promise<void>;
  clear: () => Promise<void>;
}

let mockRunCount = 0;
const clearNetworkToolHistory = vi.fn((): Promise<void> => Promise.resolve());
vi.mock("@/store/networkToolHistoryStore", () => ({
  useNetworkToolHistoryStore: <T,>(selector: (s: FakeNetworkHistoryState) => T): T =>
    selector({
      runs: Array.from({ length: mockRunCount }, () => ({ tool: "ping" })),
      loaded: true,
      load: () => Promise.resolve(),
      clear: clearNetworkToolHistory,
    }),
}));

const clearHttpMonitorHistory = vi.fn(() => Promise.resolve());
vi.mock("@/services/networkHistoryApi", () => ({
  clearHttpMonitorHistory: () => clearHttpMonitorHistory(),
}));

// The dropdown resolves its value asynchronously via core::restore_mode; return the
// explicit mode synchronously so the trigger label is deterministic.
vi.mock("@/utils/restoreMode", () => ({
  resolveRestoreMode: (settings: AppSettings) =>
    Promise.resolve(settings.restoreLastSessionMode ?? "ask"),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
  };
});

import { SessionSettings } from "./SessionSettings";

let container: HTMLDivElement;
let root: Root;

const defaultSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

function query(testId: string): HTMLElement | null {
  // Dialogs portal to document.body, so search the whole document.
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string): Promise<void> {
  await act(async () => {
    (query(testId) as HTMLButtonElement).click();
  });
}

function renderWith(settings: AppSettings, visibleFields?: Set<string>): Mock {
  const onChange = vi.fn();
  act(() => {
    root.render(
      <SessionSettings settings={settings} onChange={onChange} visibleFields={visibleFields} />
    );
  });
  return onChange;
}

function applied(onChange: Mock, prev: AppSettings): AppSettings {
  const calls = onChange.mock.calls;
  const update = calls[calls.length - 1][0] as SettingsUpdate;
  return typeof update === "function" ? update(prev) : update;
}

describe("SessionSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockHistoryLength = 0;
    mockPinnedCount = 0;
    mockRunCount = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the Startup and Session history groups with their controls", () => {
    renderWith(defaultSettings);
    expect(container.textContent).toContain("Startup");
    expect(container.textContent).toContain("Reopen last tabs on startup");
    expect(container.textContent).toContain("Session history");
    expect(query("settings-restore-last-session-mode")).not.toBeNull();
    expect(query("settings-session-history-enabled")).not.toBeNull();
    expect(query("settings-session-history-limit")).not.toBeNull();
    expect(query("settings-show-recent-sessions")).not.toBeNull();
    expect(query("settings-clear-session-history")).not.toBeNull();
  });

  it("shows the label for the explicitly-selected restore mode", () => {
    renderWith({ ...defaultSettings, restoreLastSessionMode: "always" });
    expect(query("settings-restore-last-session-mode")?.textContent).toContain("Always");
  });

  it("defaults the history-enabled toggle on and reflects an explicit off", () => {
    renderWith(defaultSettings);
    expect(query("settings-session-history-enabled")!.getAttribute("aria-checked")).toBe("true");

    act(() => root.unmount());
    root = createRoot(container);
    renderWith({ ...defaultSettings, sessionHistoryEnabled: false });
    expect(query("settings-session-history-enabled")!.getAttribute("aria-checked")).toBe("false");
  });

  it("emits the flipped history-enabled value through the updater", () => {
    const onChange = renderWith(defaultSettings);
    act(() => query("settings-session-history-enabled")!.click());
    expect(applied(onChange, defaultSettings)).toEqual(
      expect.objectContaining({ sessionHistoryEnabled: false })
    );
  });

  it("emits a numeric history limit from the number input", () => {
    const onChange = renderWith(defaultSettings);
    const input = query("settings-session-history-limit") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(input, "200");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(applied(onChange, defaultSettings)).toEqual(
      expect.objectContaining({ sessionHistoryLimit: 200 })
    );
  });

  it("disables Clear History when the history is empty", () => {
    mockHistoryLength = 0;
    renderWith(defaultSettings);
    expect((query("settings-clear-session-history") as HTMLButtonElement).disabled).toBe(true);
  });

  describe("clear session history confirmation (#6810)", () => {
    it("asks first, naming the count and the pinned entries, before clearing", async () => {
      mockHistoryLength = 42;
      mockPinnedCount = 3;
      renderWith(defaultSettings);
      const btn = query("settings-clear-session-history") as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
      await click("settings-clear-session-history");
      expect(clearSessionHistory).not.toHaveBeenCalled();
      const dialog = query("clear-session-history-confirm")!.closest('[role="alertdialog"]');
      expect(dialog?.textContent).toContain(
        "Remove all 42 recorded sessions, including 3 pinned? This cannot be undone."
      );
    });

    it("leaves the history untouched when cancelled", async () => {
      mockHistoryLength = 3;
      renderWith(defaultSettings);
      await click("settings-clear-session-history");
      await click("clear-session-history-cancel");
      expect(clearSessionHistory).not.toHaveBeenCalled();
      expect(query("clear-session-history-confirm")).toBeNull();
      expect(query("settings-clear-session-history-status")?.textContent).toBe("");
    });

    it("clears on confirm and says so beside the button", async () => {
      mockHistoryLength = 3;
      renderWith(defaultSettings);
      await click("settings-clear-session-history");
      await click("clear-session-history-confirm");
      expect(clearSessionHistory).toHaveBeenCalledTimes(1);
      const status = query("settings-clear-session-history-status")!;
      expect(status.textContent).toBe("Session history cleared");
      expect(status.getAttribute("data-kind")).toBe("success");
    });

    it("shows a failed clear in place", async () => {
      mockHistoryLength = 3;
      clearSessionHistory.mockRejectedValueOnce(new Error("disk full"));
      renderWith(defaultSettings);
      await click("settings-clear-session-history");
      await click("clear-session-history-confirm");
      const status = query("settings-clear-session-history-status")!;
      expect(status.getAttribute("data-kind")).toBe("error");
      expect(status.textContent).toContain("disk full");
    });
  });

  it("hides the Session history group when visibleFields excludes its fields", () => {
    renderWith(defaultSettings, new Set(["restoreLastSessionOnStartup"]));
    expect(query("settings-restore-last-session-mode")).not.toBeNull();
    expect(query("settings-session-history-enabled")).toBeNull();
    expect(query("settings-clear-session-history")).toBeNull();
  });

  describe("network tool history", () => {
    it("defaults the recording toggle on and emits the flipped value", () => {
      const onChange = renderWith(defaultSettings);
      const toggle = query("settings-network-tool-history-enabled")!;
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      act(() => toggle.click());
      expect(applied(onChange, defaultSettings)).toEqual(
        expect.objectContaining({ networkToolHistoryEnabled: false })
      );
    });

    it("reflects an explicit off", () => {
      renderWith({ ...defaultSettings, networkToolHistoryEnabled: false });
      expect(query("settings-network-tool-history-enabled")!.getAttribute("aria-checked")).toBe(
        "false"
      );
    });

    it("asks first, naming what is removed (#6810)", async () => {
      mockRunCount = 7;
      renderWith(defaultSettings);
      await click("settings-clear-network-tool-history");
      expect(clearNetworkToolHistory).not.toHaveBeenCalled();
      expect(clearHttpMonitorHistory).not.toHaveBeenCalled();
      const dialog = query("settings-clear-network-tool-history-confirm-confirm")!.closest(
        '[role="alertdialog"]'
      );
      expect(dialog?.textContent).toContain(
        "Remove all 7 recorded network tool runs and the check history of every HTTP monitor?"
      );
    });

    it("leaves the history untouched when cancelled (#6810)", async () => {
      renderWith(defaultSettings);
      await click("settings-clear-network-tool-history");
      await click("settings-clear-network-tool-history-confirm-cancel");
      expect(clearNetworkToolHistory).not.toHaveBeenCalled();
      expect(clearHttpMonitorHistory).not.toHaveBeenCalled();
    });

    it("clears every tool's history and every HTTP monitor's checks on confirm (#3462)", async () => {
      renderWith(defaultSettings);
      await click("settings-clear-network-tool-history");
      await click("settings-clear-network-tool-history-confirm-confirm");
      expect(clearNetworkToolHistory).toHaveBeenCalledWith();
      expect(clearHttpMonitorHistory).toHaveBeenCalledTimes(1);
      expect(query("settings-clear-network-tool-history-status")?.textContent).toBe(
        "Network tool history cleared"
      );
    });

    it("is hidden when search excludes it", () => {
      renderWith(defaultSettings, new Set(["sessionHistoryEnabled"]));
      expect(query("settings-network-tool-history-enabled")).toBeNull();
    });
  });

  describe("compact layout (#5843)", () => {
    it("shows the history limit as a compact number with a unit", () => {
      renderWith(defaultSettings);
      const input = query("settings-session-history-limit") as HTMLInputElement;
      expect(input.classList.contains("settings-number__input")).toBe(true);
      expect(query("settings-session-history-limit-unit")?.textContent).toBe("sessions");
      const frame = input.closest<HTMLElement>(".settings-number");
      expect(frame?.style.getPropertyValue("--settings-number-chars")).toBe("4");
    });

    it("keeps the clear-history buttons secondary, not danger", () => {
      mockHistoryLength = 3;
      renderWith(defaultSettings);
      for (const id of ["settings-clear-session-history", "settings-clear-network-tool-history"]) {
        const btn = query(id);
        expect(btn?.classList.contains("ui-btn--danger"), id).toBe(false);
        expect(btn?.classList.contains("ui-btn--secondary"), id).toBe(true);
      }
    });

    it("labels each clear like Stored data does, with the shared clear glyph (#8405)", () => {
      mockHistoryLength = 3;
      renderWith(defaultSettings);
      expect(query("settings-clear-session-history")?.textContent).toBe(
        CLEAR_ACTION_LABELS.sessionHistory
      );
      expect(query("settings-clear-network-tool-history")?.textContent).toBe(
        CLEAR_ACTION_LABELS.networkToolHistory
      );
      for (const id of ["settings-clear-session-history", "settings-clear-network-tool-history"]) {
        expect(query(id)?.querySelector("svg"), id).not.toBeNull();
      }
    });

    it("keeps every hint to one short sentence and moves details behind a help tip", () => {
      renderWith(defaultSettings);
      const hints = Array.from(container.querySelectorAll(".settings-form__hint"));
      for (const hint of hints) {
        expect(hint.textContent?.length ?? 0, hint.textContent ?? "").toBeLessThanOrEqual(90);
      }
      expect(query("settings-network-tool-history-help")).not.toBeNull();
      expect(query("settings-session-history-limit-help")).not.toBeNull();
    });
  });
});

describe("SessionSettings — default markers (#7893)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each([
    ["settings-session-history-enabled", "sessionHistoryEnabled", false],
    ["settings-session-history-limit", "sessionHistoryLimit", 100],
    ["settings-show-recent-sessions", "showRecentSessions", false],
    ["settings-network-tool-history-enabled", "networkToolHistoryEnabled", false],
  ] as const)("%s shows Default, then Reset that unsets it", (id, key, changed) => {
    renderWith(defaultSettings);
    expect(query(`${id}-default`)).not.toBeNull();
    const prev = { ...defaultSettings, [key]: changed };
    const onChange = renderWith(prev);
    expect(query(`${id}-default`)).toBeNull();
    act(() => query(`${id}-reset`)!.click());
    expect(applied(onChange, prev)[key]).toBeUndefined();
  });

  it("resets the restore mode and the legacy boolean behind it", async () => {
    const prev = { ...defaultSettings, restoreLastSessionMode: "never" as const };
    const onChange = renderWith(prev);
    await act(async () => {});
    await click("settings-restore-last-session-mode-reset");
    const next = applied(onChange, { ...prev, restoreLastSessionOnStartup: false });
    expect(next.restoreLastSessionMode).toBeUndefined();
    expect(next.restoreLastSessionOnStartup).toBeUndefined();
  });
});
