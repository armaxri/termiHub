/**
 * A key the user binds to one of the palette commands (#9478) shows wherever
 * that command is offered (#9777), not only in the palette: on the gear
 * menu's rows, in the view items' and Log viewer's tooltips, and on the More
 * menu's rows. Unbound, nothing changes: no key, the same names.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { FileText } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { clearOverrides, getActionAccelerator, setOverride } from "@/services/keybindings";
import type { KeyCombo } from "@/types/keybindings";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { ActivityBar } from "./ActivityBar";
import { ActivityBarMore } from "./ActivityBarMore";
import { viewAction } from "./activityBarItems";

vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));

const COMBO: KeyCombo = { key: "k", ctrl: true, alt: true, shift: true };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  clearOverrides();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearOverrides();
});

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function render(): void {
  act(() => root.render(withTooltip(<ActivityBar />)));
}

async function openGearMenu(): Promise<void> {
  const trigger = container.querySelector<HTMLButtonElement>(
    '[data-testid="activity-bar-settings"]'
  )!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  for (let i = 0; i < 20 && !document.querySelector('[data-testid="settings-menu-about"]'); i++) {
    await act(async () => {
      await nextFrame();
    });
  }
}

/** The key slot of a menu row, or `null` when the row shows no key. */
const shortcutOf = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"] .ui-menu__shortcut`)?.textContent ?? null;

/** Gear menu rows and the #9478 action each offers. */
const GEAR_ROWS: [string, string][] = [
  ["settings-menu-customize-layout", "customize-layout"],
  ["settings-menu-open-connections", "open-connections"],
  ["settings-menu-updates", "updates"],
  ["settings-menu-docs", "documentation"],
  ["settings-menu-release-notes", "release-notes"],
  ["settings-menu-log-viewer", "log-viewer"],
  ["settings-menu-crash-reports", "crash-reports"],
  ["settings-menu-export-diagnostics", "export-diagnostics"],
  ["settings-menu-report-problem", "report-problem"],
  ["settings-menu-about", "about"],
];

describe("the gear menu shows a key bound to its palette commands (#9777)", () => {
  it.each(GEAR_ROWS)("%s shows the key bound to %s", async (testId, action) => {
    setOverride(action, COMBO);
    render();
    await openGearMenu();
    expect(shortcutOf(testId)).toBe(getActionAccelerator(action));
  });

  it("shows no key while none is bound", async () => {
    render();
    await openGearMenu();
    for (const [testId] of GEAR_ROWS) expect(shortcutOf(testId), testId).toBeNull();
  });
});

describe("the activity bar's tooltips show a bound key (#9777)", () => {
  it("on the Log viewer item", () => {
    setOverride("log-viewer", COMBO);
    render();
    const item = container.querySelector('[data-testid="activity-bar-logs"]');
    expect(tooltipOf(item)).toBe(`Log viewer (${getActionAccelerator("log-viewer")})`);
    expect(item?.getAttribute("aria-label")).toBe("Log viewer");
  });

  it("on a view item, under the view's own name", () => {
    setOverride("show-view-connections", COMBO);
    render();
    const item = container.querySelector('[data-testid="activity-bar-connections"]');
    expect(tooltipOf(item)).toBe(`Connections (${getActionAccelerator("show-view-connections")})`);
    expect(item?.getAttribute("aria-label")).toBe("Connections");
  });

  it("names each view's bindable action", () => {
    expect(viewAction("files")).toBe("show-view-files");
    // Services has its own key-bound command (#6028).
    expect(viewAction("services")).toBe("show-services");
  });

  it("shows the bare name while no key is bound", () => {
    render();
    const item = container.querySelector('[data-testid="activity-bar-connections"]');
    expect(tooltipOf(item)).toBe("Connections");
  });
});

describe("the More menu shows a bound key (#9777)", () => {
  it("on the row of a view the bar had no room for", async () => {
    act(() =>
      root.render(
        withTooltip(
          <ActivityBarMore
            tabIndex={0}
            entries={[
              {
                key: "logs",
                icon: FileText,
                label: "Log viewer",
                shortcut: "Ctrl+K",
                testId: "activity-bar-logs",
                onSelect: () => {},
              },
            ]}
          />
        )
      )
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="activity-bar-more"]'
    )!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    for (let i = 0; i < 20 && !document.querySelector('[data-testid="activity-bar-logs"]'); i++) {
      await act(async () => {
        await nextFrame();
      });
    }
    expect(shortcutOf("activity-bar-logs")).toBe("Ctrl+K");
  });
});
