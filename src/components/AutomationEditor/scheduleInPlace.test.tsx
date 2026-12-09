/**
 * A schedule editor opened from "When it runs" takes the automation editor's
 * place (#7044): one dialog at a time, the automation's unsaved edits survive
 * the round trip, and Back or Escape returns to it with the focus on the
 * control that opened the schedule editor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ScheduleEditorHost } from "@/components/Schedules";
import { useAppStore } from "@/store/appStore";
import {
  automationWith,
  chooseFrom,
  click,
  mountEditor,
  query,
  typeText,
  valueOf,
  type EditorHarness,
} from "@/test/automationEditorHarness";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import { pressEscape, unsavedPromptOpen } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { withTooltip } from "@/test/tooltip";
import type { ScheduleView } from "@/types/schedule";

setupConnectionsRegion();
setupSettingsRegion();

const automation = automationWith([{ kind: "wait", delayMs: 1 }]);
const linked = {
  id: "s-1",
  name: "Nightly",
  description: "",
  action: { kind: "automation", automationId: "a-1" },
  targets: { kind: "connections", connectionIds: ["conn-1"] },
  rule: { kind: "daily", time: "09:10" },
  missedRuns: "skip",
  enabled: false,
  running: false,
  connectIfNeeded: false,
  createdAt: "",
  updatedAt: "",
} as unknown as ScheduleView;

let editor: EditorHarness;
let hostRoot: Root;
let hostContainer: HTMLDivElement;

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState());
  seedConnectionsRegion({
    connections: [{ id: "conn-1", name: "prod-web-1", config: {} as never, folderId: null }],
  });
  useAppStore.setState({ automations: [automation], schedules: [linked] });
  hostContainer = document.createElement("div");
  document.body.appendChild(hostContainer);
  hostRoot = createRoot(hostContainer);
  await act(async () => hostRoot.render(withTooltip(<ScheduleEditorHost />)));
  editor = await mountEditor(automation);
  if (query("automation-editor-when") === null) click("automation-editor-when-toggle");
  await flushAsync();
});

afterEach(() => {
  editor.unmount();
  act(() => hostRoot.unmount());
  hostContainer.remove();
});

const automationShown = () => query("automation-editor-dialog") !== null;
const scheduleShown = () => query("schedule-editor-dialog") !== null;

/** Edit the automation, then open a new schedule from "On a schedule…". */
async function newScheduleAfterAnEdit(): Promise<void> {
  typeText("automation-editor-name", "Deploy prep v2");
  await chooseFrom("automation-editor-add-trigger", "automation-editor-add-schedule");
  await flushAsync();
}

describe("the schedule editor opened from the automation editor (#7044)", () => {
  it("opens in its place: one dialog at a time", async () => {
    await newScheduleAfterAnEdit();
    expect(scheduleShown()).toBe(true);
    expect(automationShown()).toBe(false);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  it("offers Back instead of Cancel", async () => {
    await newScheduleAfterAnEdit();
    expect(query("schedule-editor-back")?.textContent).toContain("Back to the automation");
    expect(query("schedule-editor-cancel")).toBeNull();
  });

  it("Back returns to the automation with its unsaved edits and the focus on Add trigger", async () => {
    await newScheduleAfterAnEdit();
    click("schedule-editor-back");
    await flushAsync();
    expect(scheduleShown()).toBe(false);
    expect(automationShown()).toBe(true);
    expect(valueOf("automation-editor-name")).toBe("Deploy prep v2");
    expect(document.activeElement).toBe(query("automation-editor-add-trigger"));
    expect(editor.onClose).not.toHaveBeenCalled();
  });

  it("Escape returns to the automation and never closes it too", async () => {
    await newScheduleAfterAnEdit();
    pressEscape("schedule-editor-name");
    await flushAsync();
    expect(automationShown()).toBe(true);
    expect(valueOf("automation-editor-name")).toBe("Deploy prep v2");
    expect(editor.onClose).not.toHaveBeenCalled();
  });

  it("a dirty schedule asks first, then returns to the automation", async () => {
    await newScheduleAfterAnEdit();
    typeText("schedule-editor-name", "Every morning");
    click("schedule-editor-back");
    expect(unsavedPromptOpen()).toBe(true);
    click("unsaved-changes-just-close");
    await flushAsync();
    expect(scheduleShown()).toBe(false);
    expect(automationShown()).toBe(true);
    expect(valueOf("automation-editor-name")).toBe("Deploy prep v2");
  });

  it("Edit… on a linked schedule comes back to that Edit… button", async () => {
    typeText("automation-editor-name", "Deploy prep v2");
    click("automation-editor-schedule-edit-s-1");
    await flushAsync();
    expect(automationShown()).toBe(false);
    expect(query("schedule-editor-name")).not.toBeNull();
    click("schedule-editor-back");
    await flushAsync();
    expect(valueOf("automation-editor-name")).toBe("Deploy prep v2");
    expect(document.activeElement).toBe(query("automation-editor-schedule-edit-s-1"));
  });

  it("opened elsewhere, the schedule editor keeps Cancel and leaves the automation editor alone", async () => {
    act(() => useAppStore.getState().openScheduleEditor({ scheduleId: "s-1" }));
    await flushAsync();
    expect(query("schedule-editor-cancel")).not.toBeNull();
    expect(query("schedule-editor-back")).toBeNull();
    expect(automationShown()).toBe(true);
  });
});
