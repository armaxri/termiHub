/**
 * Command palette tests (#1484), row rendering: accelerators, connection-type badges, icons,
 * the reason a disabled command shows, the result count and badge styling.
 *
 * The connect flow itself is covered by useConnectSavedConnection's own tests;
 * here it is mocked so the palette's wiring is verified in isolation.
 */
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import { activeLabel, keydown, setupCommandPalette, typeInto } from "@/test/commandPaletteHarness";

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn(() => Promise.resolve()) }),
}));

setupCommandPalette();

describe("CommandPalette", () => {
  it("shows the command's effective accelerator on its row (#4013)", () => {
    typeInto("new term");
    const expected = getActionAccelerator("new-terminal");
    // The default binding exists, so the row must render it — not a blank slot.
    expect(expected).toBeTruthy();
    const row = document.querySelector('[data-testid="command-palette-item-command:new-terminal"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector(".command-palette__accelerator")?.textContent).toBe(expected);
    // A command row carries an accelerator, never a connection-type badge.
    expect(row?.querySelector(".command-palette__type")).toBeNull();
  });

  it("shows the connection-type badge on a saved connection's row (#4013)", () => {
    typeInto("production");
    const row = document.querySelector('[data-testid="command-palette-item-connection:c1"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector(".command-palette__label")?.textContent).toBe("Production Server");
    // Sentence case, no all-caps badge (#6183, files-4): the type's own name,
    // also while the registry has none, never its raw id (#8737).
    expect(row?.querySelector(".command-palette__type")?.textContent).toBe("SSH");
    act(() =>
      useAppStore.setState({
        connectionTypes: [{ typeId: "ssh", displayName: "SSH" } as never],
      })
    );
    expect(row?.querySelector(".command-palette__type")?.textContent).toBe("SSH");
    // A connection row has no accelerator.
    expect(row?.querySelector(".command-palette__accelerator")).toBeNull();
  });

  it("surfaces a context-bound command disabled when no target applies", () => {
    // The initial state has an empty active panel, so Close tab has no target.
    typeInto("close tab");
    const top = document.querySelector('[role="option"]');
    expect(top?.querySelector(".command-palette__label")?.textContent).toBe("Close tab");
    expect(top?.getAttribute("aria-disabled")).toBe("true");
  });

  it("starts the highlight on the first hit that can run, not a disabled top hit (#8733)", () => {
    typeInto("close tab");
    const active = document.querySelector('[role="option"][aria-selected="true"]');
    expect(active?.getAttribute("aria-disabled")).toBeNull();
    expect(activeLabel()).not.toBe("Close tab");
    // The disabled row stays listed first, and Home still reaches it.
    keydown("Home");
    expect(activeLabel()).toBe("Close tab");
  });

  describe("a disabled command says why (#6478)", () => {
    const closeTab = () =>
      document.querySelector<HTMLElement>('[data-testid="command-palette-item-command:close-tab"]');

    it("shows the reason on the row, not only on hover", () => {
      typeInto("close tab");
      const reason = closeTab()?.querySelector(".command-palette__reason");
      // Through the shared blocked mark, as every row that cannot run (#9091).
      expect(reason?.textContent).toBe("Blocked · No tab open");
      // Cut at its end and named in full on hover, by the shared primitive (#8737).
      expect(reason?.querySelector(".ui-truncate")?.textContent).toBe("Blocked · No tab open");
      expect(closeTab()?.getAttribute("title")).toBeNull();
    });

    it("gives the reason to a screen reader on the option and when arrowed onto", () => {
      typeInto("close tab");
      keydown("Home");
      const row = closeTab()!;
      const describedBy = row.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)?.textContent).toBe("Blocked · No tab open");
      const status = document.querySelector('[data-testid="command-palette-unavailable"]');
      expect(status?.getAttribute("aria-live")).toBe("polite");
      expect(status?.textContent).toBe("Close tab: No tab open");
    });

    it("says nothing while the highlighted entry can run", () => {
      typeInto("new terminal");
      expect(
        document.querySelector('[data-testid="command-palette-unavailable"]')?.textContent
      ).toBe("");
      const row = document.querySelector(
        '[data-testid="command-palette-item-command:new-terminal"]'
      );
      expect(row?.querySelector(".command-palette__reason")).toBeNull();
      expect(row?.hasAttribute("aria-describedby")).toBe(false);
    });

    it("is drawn in the disabled colour, not italic or faded", () => {
      const css = readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "CommandPalette.css"),
        "utf8"
      );
      const rule = css.match(/\.command-palette__item--disabled\s*\{([^}]*)\}/)?.[1] ?? "";
      expect(rule).toMatch(/color:\s*var\(--text-disabled\)/);
      expect(rule).not.toMatch(/italic/);
      expect(rule).not.toMatch(/opacity/);
    });
  });
});

describe("CommandPalette — icons, a counted result and the shortcut (#6158)", () => {
  const row = (key: string) =>
    document.querySelector<HTMLElement>(`[data-testid="command-palette-item-command:${key}"]`);

  it("shows each command with its own icon", () => {
    typeInto("show automations");
    const automations = row("show-view-automations")?.querySelector(".command-palette__icon svg");
    typeInto("new terminal");
    const terminal = row("new-terminal")?.querySelector(".command-palette__icon svg");
    expect(automations?.getAttribute("class")).toContain("lucide-zap");
    expect(terminal?.getAttribute("class")).not.toBe(automations?.getAttribute("class"));
  });

  it("finds New connection… and the gear menu's items", () => {
    typeInto("new connection");
    expect(activeLabel()).toBe("New connection…");
    typeInto("export diagnostics");
    expect(activeLabel()).toBe("Export diagnostics…");
  });

  it("says how many results there are, politely", () => {
    typeInto("show automations");
    const status = document.querySelector('[data-testid="command-palette-count"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toMatch(/^\d+ results?$/);
  });
});

describe("palette badges are sentence case (#6183, files-4)", () => {
  it("draws no all-caps badge", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "CommandPalette.css"),
      "utf8"
    );
    const rule = css.match(/\.command-palette__type\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).not.toMatch(/text-transform\s*:\s*uppercase/);
  });
});
