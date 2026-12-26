/**
 * A step moves into and out of a Condition or Loop (#9306): from its menu
 * ("Move to ▸", "Move out", "Move into", "Wrap in …"), with the keys on its
 * handle, and the menu's moves are the shared row-menu items with their keys.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { useAppStore } from "@/store/appStore";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { DND_KEYBOARD_ROUTE } from "@/components/ui/dndSetup";
import { reorderShortcutHint } from "@/hooks/useListReorder";
import {
  automationWith,
  chooseStep,
  click,
  mountEditor,
  MOVE_CHORD,
  press,
  query,
  type EditorHarness,
} from "@/test/automationEditorHarness";
import { openMenu } from "@/test/automationRowMenu";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { expectPointerDraggable } from "@/test/dragDescription";
import { flushAsync } from "@/test/flushAsync";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { stepMoveOutInHint } from "./stepKeys";

setupConnectionsRegion();
setupSettingsRegion();

const send = (command: string): AutomationStep => ({ kind: "send-command", command });
const condition: AutomationStep = {
  kind: "conditional",
  condition: { left: "${env}", op: "eq", right: "prod" },
  then: [send("inside")],
};
const stored = automationWith([send("first"), condition, send("last")]);

let editor: EditorHarness;
beforeEach(async () => {
  useAppStore.setState({ ...automationLibraryState([stored]), schedules: [] });
  editor = await mountEditor(stored);
});
afterEach(() => editor.unmount());

const live = () => query("automation-editor-live")?.textContent;

/** Choose a list of the step's "Move to ▸" by its words. */
async function moveTo(path: string, label: string) {
  openMenu(`automation-editor-step-more-${path}`);
  const trigger = query(`automation-editor-step-move-to-${path}`)!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  await flushAsync();
  const submenu = query(`automation-editor-step-move-to-${path}-submenu`)!;
  const item = Array.from(submenu.querySelectorAll<HTMLElement>("[role=menuitem]")).find((el) =>
    el.textContent?.includes(label)
  );
  if (!item) throw new Error(`no ${label} in Move to`);
  act(() => item.click());
  await flushAsync();
  await flushAsync();
}

describe("moving a step into and out of a condition (#9306)", () => {
  it("moves a top-level step into a condition's Otherwise from Move to ▸", async () => {
    await moveTo("0", "Condition 2 › Otherwise");
    expect(live()).toBe("Moved to Condition 1, Otherwise, position 1 of 1.");
    // The condition opened, so the moved step shows, and its handle has the focus.
    expect(document.activeElement).toBe(query("automation-editor-step-grip-0-else-0"));
    const saved = await editor.save();
    expect(saved.steps).toEqual([{ ...condition, else: [send("first")] }, send("last")]);
  });

  it("moves a step out of its branch and back in with the keys on its handle", async () => {
    click("automation-editor-step-toggle-1");
    press("automation-editor-step-grip-1-then-0", "ArrowLeft", MOVE_CHORD);
    expect(live()).toBe("Moved to the steps, position 3 of 4.");
    expect(document.activeElement).toBe(query("automation-editor-step-grip-2"));
    expect((await editor.save()).steps).toEqual([
      send("first"),
      { ...condition, then: [] },
      send("inside"),
      send("last"),
    ]);
    press("automation-editor-step-grip-2", "ArrowRight", MOVE_CHORD);
    expect(live()).toBe("Moved to Condition 2, Then, position 1 of 1.");
    expect(document.activeElement).toBe(query("automation-editor-step-grip-1-then-0"));
    expect(query("automation-editor-step-2")).not.toBeNull();
    expect(query("automation-editor-step-3")).toBeNull();
  });

  it("moves a step out and into the condition above from its menu", async () => {
    click("automation-editor-step-toggle-1");
    await chooseStep("1-then-0", "move-out");
    expect(query("automation-editor-step-kind-2")?.textContent).toBe("Run command");
    await chooseStep("2", "move-into");
    await chooseStep("2", "move-into");
    expect((await editor.save()).steps).toEqual([
      send("first"),
      { ...condition, then: [send("inside"), send("last")] },
    ]);
  });

  it("wraps a step in a new loop that takes its place", async () => {
    await chooseStep("2", "wrap-loop");
    expect(document.activeElement).toBe(query("automation-editor-step-grip-2-body-0"));
    expect((await editor.save()).steps[2]).toEqual({
      kind: "loop",
      loop: { kind: "count", count: 3 },
      body: [send("last")],
    });
  });

  it("deletes a step with Delete on its handle, with Undo", async () => {
    press("automation-editor-step-grip-0", "Delete");
    expect(query("automation-editor-step-deleted")?.textContent).toContain("Deleted Run command.");
    expect(query("automation-editor-step-2")).toBeNull();
    click("automation-editor-step-undo");
    expect(query("automation-editor-step-2")).not.toBeNull();
  });

  it("builds the menu's moves from the shared items, each with its key", () => {
    click("automation-editor-step-toggle-1");
    openMenu("automation-editor-step-more-1-then-0");
    expect(query("automation-editor-step-up-1-then-0")?.textContent).toContain(
      reorderShortcutHint("Up")
    );
    expect(query("automation-editor-step-down-1-then-0")?.textContent).toContain(
      reorderShortcutHint("Down")
    );
    expect(query("automation-editor-step-move-out-1-then-0")?.textContent).toContain(
      stepMoveOutInHint("out")
    );
    expect(query("automation-editor-step-delete-1-then-0")?.textContent).toContain("Delete");
    // A top-level step has nothing to move out of.
    expect(query("automation-editor-step-move-into-1-then-0")).toBeNull();
  });

  it("says how to move a step from the keyboard", () => {
    expectPointerDraggable(query("automation-editor-step-grip-0")!, DND_KEYBOARD_ROUTE.stepKeys);
  });
});
