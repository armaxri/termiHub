/**
 * SafetyPromptSettings: the confirmation/warning prompts split out
 * of the old "General" category. These tests pin that each guard toggle renders,
 * reflects its (default-on) value, drives the function-updater onChange with the
 * flipped value, groups under the right sub-headers, and honors `visibleFields`.
 * Part of #2934.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Mock } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AppSettings } from "@/types/connection";
import { SafetyPromptSettings, closeLiveSessionConfirmHelp } from "./SafetyPromptSettings";
import type { SettingsUpdate } from "./GeneralSettings";

let container: HTMLDivElement;
let root: Root;

const defaultSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function renderWith(settings: AppSettings, visibleFields?: Set<string>): Mock {
  const onChange = vi.fn();
  act(() => {
    root.render(
      <SafetyPromptSettings settings={settings} onChange={onChange} visibleFields={visibleFields} />
    );
  });
  return onChange;
}

/** Resolve the last onChange arg (a function updater in this panel) against `prev`. */
function applied(onChange: Mock, prev: AppSettings): AppSettings {
  const calls = onChange.mock.calls;
  const update = calls[calls.length - 1][0] as SettingsUpdate;
  return typeof update === "function" ? update(prev) : update;
}

describe("SafetyPromptSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the sub-headers, the close choice and the five guard toggles by default", () => {
    renderWith(defaultSettings);
    expect(container.textContent).toContain("Close confirmations");
    expect(container.textContent).toContain("Delete confirmations");
    expect(container.textContent).toContain("Network operation warnings");
    for (const id of [
      "settings-close-live-session-confirm",
      "settings-confirm-close-background-tab",
      "settings-confirm-undoable-delete",
      "settings-warn-large-port-scan",
      "settings-warn-large-ping-sweep",
    ]) {
      expect(query(id)).not.toBeNull();
    }
  });

  it("defaults each guard toggle to on when the setting is unset", () => {
    renderWith(defaultSettings);
    expect(query("settings-warn-large-port-scan")!.getAttribute("aria-checked")).toBe("true");
  });

  it("leaves the background session tab's confirm off when unset (#10158)", () => {
    renderWith(defaultSettings);
    expect(query("settings-confirm-close-background-tab")!.getAttribute("aria-checked")).toBe(
      "false"
    );
  });

  describe("one live-session close choice (#5844)", () => {
    const trigger = () => query("settings-close-live-session-confirm")!;

    it("replaces the two overlapping close toggles", () => {
      renderWith(defaultSettings);
      expect(query("settings-confirm-close-tab-on-shortcut")).toBeNull();
      expect(query("settings-confirm-close-live-session")).toBeNull();
      expect(container.textContent).toContain("Ask before closing a live session");
    });

    it("shows 'Only when a program is running' and the plain Default tag when unset (#6751)", () => {
      renderWith(defaultSettings);
      expect(trigger().textContent).toContain("Only when a program is running");
      expect(query("settings-close-live-session-confirm-default")).not.toBeNull();
      expect(query("settings-close-live-session-confirm-reset")).toBeNull();
    });

    it.each([
      ["always", "Always"],
      ["shortcut", "Only for keyboard shortcuts"],
      ["pointer", "Only for mouse closes"],
      ["never", "Never"],
    ] as const)("reflects a stored %s choice", (value, label) => {
      renderWith({ ...defaultSettings, closeLiveSessionConfirm: value });
      expect(trigger().textContent).toContain(label);
    });

    it("lists every choice when opened", () => {
      renderWith(defaultSettings);
      act(() => {
        trigger().focus();
        trigger().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      const labels = Array.from(document.querySelectorAll('[role="option"]')).map(
        (o) => o.textContent
      );
      expect(labels).toEqual([
        "Only when a program is running",
        "Always",
        "Only for keyboard shortcuts",
        "Only for mouse closes",
        "Never",
      ]);
    });

    it("resets an overridden choice to the default", () => {
      const start = { ...defaultSettings, closeLiveSessionConfirm: "never" as const };
      const onChange = renderWith(start);
      act(() => query("settings-close-live-session-confirm-reset")!.click());
      expect(applied(onChange, start).closeLiveSessionConfirm).toBeUndefined();
    });

    it("falls back to the default for an unknown stored value", () => {
      renderWith({
        ...defaultSettings,
        closeLiveSessionConfirm: "sometimes" as unknown as "always",
      });
      expect(trigger().textContent).toContain("Only when a program is running");
    });
  });

  describe("when a shell exits normally (#6751)", () => {
    const exitTrigger = () => query("settings-shell-exit-tab-action")!;

    it("shows 'Close the tab' and the plain Default tag when unset", () => {
      renderWith(defaultSettings);
      expect(exitTrigger().textContent).toContain("Close the tab");
      expect(query("settings-shell-exit-tab-action-default")).not.toBeNull();
    });

    it("reflects a stored keep choice and resets it to the default", () => {
      const start = { ...defaultSettings, shellExitTabAction: "keep" as const };
      const onChange = renderWith(start);
      expect(exitTrigger().textContent).toContain("Keep the tab open");
      act(() => query("settings-shell-exit-tab-action-reset")!.click());
      expect(applied(onChange, start).shellExitTabAction).toBeUndefined();
    });
  });

  describe("copy (#10212)", () => {
    /** The text of the nearest label row of `testId`'s field. */
    const fieldText = (testId: string) =>
      query(testId)!.closest(".settings-form__field")!.textContent ?? "";

    it("words every confirm as Ask before, warnings only for network scans", () => {
      renderWith(defaultSettings);
      expect(fieldText("settings-confirm-undoable-delete")).toContain(
        "Ask before deletes that can be undone"
      );
      expect(container.textContent).not.toContain("Confirm before");
    });

    it("says in the delete help what else it covers and what always asks", () => {
      renderWith(defaultSettings);
      act(() => query("settings-confirm-undoable-delete-help")!.click());
      const help =
        document.querySelector('[data-testid="settings-confirm-undoable-delete-help-content"]')
          ?.textContent ?? "";
      expect(help).toContain("schedules");
      expect(help).toContain("Wake-on-LAN devices");
      expect(help).toContain("The Undo toast appears either way.");
      expect(help).toContain("connected or running, always asks");
    });

    it("writes the live-session hint as a sentence", () => {
      renderWith(defaultSettings);
      expect(query("settings-close-live-session-confirm-hint")!.textContent).toBe(
        "Whether closing a tab, panel or group with a running session asks first."
      );
    });

    it("says background-session tabs follow their own switch", () => {
      expect(closeLiveSessionConfirmHelp()).toContain(
        "Tabs with a background session follow “Ask before closing a background session tab” below."
      );
    });
  });

  it("turns the undoable-delete confirmation back on (#5158)", () => {
    const start = { ...defaultSettings, confirmUndoableDelete: false };
    const onChange = renderWith(start);
    expect(query("settings-confirm-undoable-delete")!.getAttribute("aria-checked")).toBe("false");
    act(() => query("settings-confirm-undoable-delete")!.click());
    expect(applied(onChange, start)).toEqual(
      expect.objectContaining({ confirmUndoableDelete: true })
    );
  });

  it("toggles the multi-line paste confirmation, default on (#6748)", () => {
    const onChange = renderWith(defaultSettings);
    const toggle = query("settings-warn-multi-line-paste")!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    act(() => toggle.click());
    expect(applied(onChange, defaultSettings)).toEqual(
      expect.objectContaining({ warnMultiLinePaste: false })
    );
  });

  it("emits true when a disabled warning is toggled back on", () => {
    const start = { ...defaultSettings, warnLargePortScan: false };
    const onChange = renderWith(start);
    act(() => query("settings-warn-large-port-scan")!.click());
    expect(applied(onChange, start)).toEqual(expect.objectContaining({ warnLargePortScan: true }));
  });

  it("hides the Close-confirmations group when visibleFields excludes all its fields", () => {
    renderWith(defaultSettings, new Set(["warnLargePortScan"]));
    expect(container.textContent).not.toContain("Close confirmations");
    expect(query("settings-close-live-session-confirm")).toBeNull();
    // The network-warnings group survives because one of its fields is visible.
    expect(container.textContent).toContain("Network operation warnings");
    expect(query("settings-warn-large-port-scan")).not.toBeNull();
    expect(query("settings-warn-large-ping-sweep")).toBeNull();
  });
});

describe("SafetyPromptSettings — default markers (#7897)", () => {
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
    ["settings-confirm-close-background-tab", "confirmCloseBackgroundTab", true],
    ["settings-warn-multi-line-paste", "warnMultiLinePaste", false],
    ["settings-confirm-undoable-delete", "confirmUndoableDelete", false],
    ["settings-warn-large-port-scan", "warnLargePortScan", false],
    ["settings-warn-large-ping-sweep", "warnLargePingSweep", false],
  ] as const)("%s shows Default, then Reset that unsets it", (id, key, changed) => {
    renderWith(defaultSettings);
    expect(query(`${id}-default`)?.textContent).toBe("Default");
    expect(query(`${id}-reset`)).toBeNull();

    const prev = { ...defaultSettings, [key]: changed };
    const onChange = renderWith(prev);
    expect(query(`${id}-default`)).toBeNull();
    act(() => query(`${id}-reset`)!.click());
    expect(applied(onChange, prev)[key]).toBeUndefined();
  });

  it("treats a stored value equal to the default as Default", () => {
    renderWith({ ...defaultSettings, warnMultiLinePaste: true });
    expect(query("settings-warn-multi-line-paste-default")).not.toBeNull();
  });
});
