import { describe, it, expect, vi } from "vitest";
import { commandEntries, recordLabelOf, type PaletteCommandContext } from "./paletteCommandEntries";

function context(overrides: Partial<PaletteCommandContext> = {}): PaletteCommandContext {
  return {
    recordLabel: "Open a terminal and record",
    canBrowseFiles: false,
    canToggleFavorite: false,
    canMoveAllTabs: false,
    bulkSelection: [],
    openBulkEdit: () => {},
    ...overrides,
  };
}

const byKey = (ctx: PaletteCommandContext, key: string) =>
  commandEntries(ctx).find((entry) => entry.key === key);

describe("recordLabelOf", () => {
  it("says what the record command does now", () => {
    expect(recordLabelOf(true, "bash")).toBe("Stop recording");
    expect(recordLabelOf(false, null)).toBe("Open a terminal and record");
    expect(recordLabelOf(false, "bash")).toBe("Start recording in bash");
  });
});

describe("commandEntries", () => {
  it("labels the record command with the given label", () => {
    expect(
      byKey(context({ recordLabel: "Stop recording" }), "command:toggle-macro-recording")
    ).toMatchObject({ label: "Stop recording" });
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
