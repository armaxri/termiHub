import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RowLines, type RowLinesProps } from "./AutomationRowLines";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { runBlockedReason } from "@/utils/runBlocked";
import type { Automation } from "@/types/generated/Automation";

const program: Automation = {
  id: "a",
  name: "Release",
  tags: [],
  steps: [{ kind: "run-local-process", program: "make", args: [] }],
  triggers: [],
  createdAt: "",
  updatedAt: "",
};

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function render(over: Partial<RowLinesProps> = {}) {
  const props: RowLinesProps = {
    id: "a",
    name: "Release",
    targets: [],
    blocked: null,
    importedInPart: [],
    onEdit: vi.fn(),
    triggers: null,
    nextRun: null,
    onSetTriggers: vi.fn(),
    ...over,
  };
  act(() => root.render(withTooltip(<RowLines {...props} />)));
}

describe("RowLines (#6492)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("ends the local-programs reason with a full stop and makes “Turn it on.” a link", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    const blocked = runBlockedReason(program, () => undefined, {
      experimental: true,
      localPrograms: false,
    });
    render({ blocked });
    const line = query("automation-blocked-reason-a")!;
    expect(line.textContent).toBe(
      "It starts a program on this computer, and Settings ▸ Local programs ▸ Allow automations " +
        "to run local programs is off. Turn it on."
    );
    const link = query("automation-blocked-turn-on-a")!;
    expect(link.tagName).toBe("BUTTON");
    expect(link.className).toBe("automation-item__link");
    expect(link.textContent).toBe("Turn it on.");
    expect(link.getAttribute("aria-label")).toBe(
      "Turn on Allow automations to run local programs in Settings ▸ Local programs"
    );
    act(() => link.click());
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "local-programs" });
  });

  it("shows any other reason as text, without a link", () => {
    render({ blocked: runBlockedReason(program, () => undefined, false) });
    expect(query("automation-blocked-reason-a")!.textContent).toContain(
      "Allow experimental features"
    );
    expect(query("automation-blocked-turn-on-a")).toBeNull();
  });

  it("warns, in the line, that triggers on cannot start it; the switch keeps its look", () => {
    render({
      blocked: "Cannot run.",
      triggers: {
        on: true,
        effective: false,
        blocked: true,
        text: "Triggers are on but cannot start it · Hotkey F9",
        triggersLength: "Hotkey F9".length,
      },
    });
    expect(query("automation-armed-a")!.textContent).toBe(
      "Triggers are on but cannot start it · Hotkey F9"
    );
    const mark = query("automation-armed-warning-a")!;
    expect(mark.parentElement!.className).toContain("automation-item__line--warning");
    // The switch is the usual one: on, enabled, never styled as off.
    const toggle = query("automation-arm-toggle-a")!;
    expect(toggle.hasAttribute("disabled")).toBe(false);
    expect(toggle.getAttribute("data-state")).toBe("checked");
  });

  it("names the switch and says its state in the tooltip (automation-1, #7524)", () => {
    render({
      triggers: {
        on: true,
        effective: true,
        blocked: false,
        text: "Triggers on · Hotkey F9",
        triggersLength: "Hotkey F9".length,
      },
    });
    const toggle = query("automation-arm-toggle-a")!;
    expect(toggle.getAttribute("aria-label")).toBe("Turn off the triggers of Release");
    act(() => {
      toggle.focus();
    });
    const tip = document.querySelector(".ui-tooltip__content");
    expect(tip?.textContent).toContain(
      "Triggers on. Switches its triggers on or off. You can still run it yourself."
    );
  });

  it("has no warning mark while the triggers are off", () => {
    render({
      blocked: "Cannot run.",
      triggers: {
        on: false,
        effective: false,
        blocked: true,
        text: "Triggers off · Hotkey F9",
        triggersLength: "Hotkey F9".length,
      },
    });
    expect(query("automation-armed-warning-a")).toBeNull();
  });
});
