import { describe, it, expect, vi } from "vitest";
import { commandEntries, type PaletteCommandContext } from "./paletteCommandEntries";

function context(overrides: Partial<PaletteCommandContext> = {}): PaletteCommandContext {
  return {
    stateLabels: {},
    canBrowseFiles: false,
    canToggleFavorite: false,
    canMoveTab: false,
    canMoveAllTabs: false,
    bulkSelection: [],
    openBulkEdit: () => {},
    ...overrides,
  };
}

const byKey = (ctx: PaletteCommandContext, key: string) =>
  commandEntries(ctx).find((entry) => entry.key === key);

describe("commandEntries", () => {
  it("labels each toggle with what it does now (#8734)", () => {
    const stateLabels = {
      "toggle-macro-recording": "Stop recording",
      "toggle-broadcast": "Stop broadcasting input",
      "toggle-pin-tab": "Unpin tab",
    };
    expect(byKey(context({ stateLabels }), "command:toggle-macro-recording")).toMatchObject({
      label: "Stop recording",
    });
    expect(byKey(context({ stateLabels }), "command:toggle-broadcast")).toMatchObject({
      label: "Stop broadcasting input",
    });
    // Its binding's name still finds it.
    expect(byKey(context({ stateLabels }), "command:toggle-pin-tab")).toMatchObject({
      label: "Unpin tab",
      aliases: expect.arrayContaining(["Pin or unpin tab"]),
    });
  });

  it("names Reset terminal and says what it is for (#8832)", () => {
    expect(byKey(context(), "command:reset-terminal")).toMatchObject({
      label: "Reset terminal",
      description: "Fix garbled text or a stuck mouse mode",
      accelerator: null,
      aliases: expect.arrayContaining(["Garbled terminal"]),
    });
  });

  it("keeps the binding's label for a command without a state label", () => {
    expect(byKey(context(), "command:toggle-pin-tab")).toMatchObject({
      label: "Pin or unpin tab",
    });
  });

  it("offers the sub-pickers only when they have something to pick (#7099, #7230)", () => {
    expect(byKey(context(), "command:browse-files-on")).toMatchObject({
      available: false,
      picker: "browse-files",
    });
    expect(byKey(context({ canToggleFavorite: true }), "command:toggle-favorite")).toMatchObject({
      available: true,
      picker: "favorite",
    });
  });

  it("names and opens the tree's multi-selection in the bulk editor (#7231)", () => {
    const openBulkEdit = vi.fn();
    const entry = byKey(
      context({ bulkSelection: ["a", "b"], openBulkEdit }),
      "command:bulk-edit-connections"
    );
    expect(entry).toMatchObject({ label: "Edit 2 connections…", available: true });
    if (entry?.kind === "command") entry.run();
    expect(openBulkEdit).toHaveBeenCalledWith(["a", "b"]);
  });

  it("makes Go to tab… open its sub-picker (#7930)", () => {
    expect(byKey(context(), "command:go-to-tab")).toMatchObject({ picker: "tabs" });
  });

  it("offers Move tab to window as a picker while the active tab can move (#9476)", () => {
    expect(byKey(context({ canMoveTab: true }), "command:move-tab-to-window")).toMatchObject({
      label: "Move tab to window…",
      available: true,
      picker: "move-tab",
      aliases: expect.arrayContaining(["Move to window"]),
    });
    expect(byKey(context(), "command:move-tab-to-window")).toMatchObject({
      available: false,
      unavailableReason: "This tab can't move to another window",
    });
  });

  it("offers Move all tabs to window as a picker while this window has tabs (#8698)", () => {
    expect(
      byKey(context({ canMoveAllTabs: true }), "command:move-all-tabs-to-window")
    ).toMatchObject({
      label: "Move all tabs to window…",
      available: true,
      picker: "move-all-tabs",
    });
    expect(byKey(context(), "command:move-all-tabs-to-window")).toMatchObject({
      available: false,
      unavailableReason: "This window has no tabs",
    });
  });
});
