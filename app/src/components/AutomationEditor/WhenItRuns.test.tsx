/**
 * "When it runs" (#5818): triggers with their settings right under them,
 * the Armed switch, and the schedules that run the automation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { act } from "react";
import { useAppStore } from "@/store/appStore";
import {
  automationWith,
  chooseFrom,
  chooseStep,
  click,
  mountEditor,
  pick,
  query,
  typeText,
  type EditorHarness,
} from "@/test/automationEditorHarness";
import { installConnectionIdChangesHarness } from "@/test/connectionIdChangesHarness";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { leaveField } from "@/test/leaveField";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";
import type { ScheduleView } from "@/types/schedule";

setupConnectionsRegion();
setupSettingsRegion();

const openScheduleEditor = vi.fn();
const realOpenScheduleEditor = useAppStore.getState().openScheduleEditor;

const schedule = {
  id: "s-1",
  name: "Nightly",
  action: { kind: "automation", automationId: "a-1" },
  targets: { kind: "connections", connectionIds: ["conn-1"] },
  rule: { kind: "daily", time: "09:10" },
  missedRuns: "skip",
  enabled: false,
  running: false,
  connectIfNeeded: false,
} as unknown as ScheduleView;

let editor: EditorHarness;
async function open(
  triggers: AutomationTrigger[] = [],
  {
    isNew = false,
    off = false,
    steps = [{ kind: "wait", delayMs: 1 }],
  }: { isNew?: boolean; off?: boolean; steps?: AutomationStep[] } = {}
): Promise<void> {
  const automation = automationWith(steps, { triggers });
  if (off) automation.triggersEnabled = false;
  editor = await mountEditor(automation, { isNew });
  if (query("automation-editor-when") === null) click("automation-editor-when-toggle");
  await flushAsync();
}
const add = (kind: string) =>
  chooseFrom("automation-editor-add-trigger", `automation-editor-add-trigger-${kind}`);
const savedTriggers = async () => (await editor.save()).triggers;

beforeEach(() => {
  openScheduleEditor.mockReset();
  useAppStore.setState({ automations: [], schedules: [], openScheduleEditor });
  seedConnectionsRegion({
    connections: [
      { id: "conn-1", name: "prod-web-1", config: {} as never, folderId: null },
      { id: "conn-2", name: "prod-web-2", config: {} as never, folderId: null },
    ],
  });
});
afterEach(() => {
  editor.unmount();
  useAppStore.setState({ openScheduleEditor: realOpenScheduleEditor });
});

describe("triggers", () => {
  it("says that it always runs by hand", async () => {
    await open();
    expect(query("automation-editor-when-manual")?.textContent).toContain("When you run it");
    expect(query("automation-editor-triggers")).toBeNull();
  });

  it("puts the triggers' switch first, with one line, and no separate note (#6700)", async () => {
    await open([{ kind: "hotkey", binding: "F9" }]);
    expect(query("automation-editor-when-manual")).toBeNull();
    const when = query("automation-editor-when")!;
    const first = when.firstElementChild!;
    expect(first.contains(query("automation-editor-armed"))).toBe(true);
    expect(first.textContent).toContain("You can always run it yourself");
  });

  it("marks the run-by-hand line as a note, not a Run button (#6249)", async () => {
    await open();
    const line = query("automation-editor-when-manual")!;
    expect(line.querySelector(".lucide-play")).toBeNull();
    expect(line.querySelector(".lucide-info")).not.toBeNull();
  });

  it("adds a hotkey, focused", async () => {
    await open();
    await add("hotkey");
    expect(document.activeElement).toBe(query("automation-trigger-binding-0"));
    typeText("automation-trigger-binding-0", "Ctrl+Alt+H");
    expect(await savedTriggers()).toEqual([{ kind: "hotkey", binding: "Ctrl+Alt+H" }]);
  });

  it("adds an on-connect trigger and warns while it has no connection", async () => {
    await open();
    await add("on-connect");
    expect(query("automation-trigger-connection-0-none")).not.toBeNull();
    click("automation-trigger-connection-0-conn-2");
    expect(query("automation-trigger-connection-0-none")).toBeNull();
    expect(await savedTriggers()).toEqual([{ kind: "on-connect", connectionIds: ["conn-2"] }]);
  });

  it("binds through the shared picker: search and folder groups (#9305)", async () => {
    seedConnectionsRegion({
      folders: [{ id: "f-db", name: "Databases", parentId: null, isExpanded: false }],
      connections: [
        { id: "conn-1", name: "prod-web-1", config: {} as never, folderId: null },
        { id: "conn-2", name: "prod-web-2", config: {} as never, folderId: null },
        { id: "conn-3", name: "pg-main", config: {} as never, folderId: "f-db" },
        { id: "conn-4", name: "pg-replica", config: {} as never, folderId: "f-db" },
      ],
    });
    await open();
    await add("on-connect");
    typeText("automation-trigger-connection-0-search", "databases");
    expect(query("automation-trigger-connection-0-conn-1")).toBeNull();
    click("automation-trigger-connection-0-folder-f-db-check");
    expect(await savedTriggers()).toEqual([
      { kind: "on-connect", connectionIds: ["conn-3", "conn-4"] },
    ]);
  });

  it("names a deleted connection, says the trigger starts nothing, and removes it", async () => {
    await open([
      { kind: "on-output-match", connectionIds: ["Work/Old Box"], pattern: "Continue?" },
    ]);
    const row = query("automation-trigger-connection-0-deleted-0")!;
    expect(row.textContent).toContain("Deleted connection “Old Box”");
    expect(query("automation-trigger-connection-0-none")!.textContent).toContain("never starts it");
    click("automation-trigger-connection-0-conn-1");
    expect(query("automation-trigger-connection-0-none")).toBeNull();
    click("automation-trigger-connection-0-deleted-remove-0");
    expect(query("automation-trigger-connection-0-deleted-0")).toBeNull();
    expect(await savedTriggers()).toEqual([
      { kind: "on-output-match", connectionIds: ["conn-1"], pattern: "Continue?" },
    ]);
  });

  it("names a deleted connection also when no connection is saved any more", async () => {
    seedConnectionsRegion({ connections: [] });
    await open([{ kind: "on-connect", connectionIds: ["Work/Old Box"] }]);
    expect(query("automation-trigger-connection-0-deleted-0")).not.toBeNull();
    expect(query("automation-trigger-connection-0-none")).not.toBeNull();
  });

  it("adds an on-disconnect trigger with its cause", async () => {
    await open();
    await add("on-disconnect");
    click("automation-trigger-connection-0-conn-1");
    await pick("automation-trigger-when-0", "Any disconnect");
    expect(await savedTriggers()).toEqual([
      { kind: "on-disconnect", connectionIds: ["conn-1"], when: "any" },
    ]);
  });

  it("edits an on-output-match pattern, regex flag and limits, under their own card", async () => {
    await open();
    await add("on-output-match");
    const card = query("automation-editor-trigger-0")!;
    expect(card.contains(query("automation-trigger-pattern-0"))).toBe(true);
    click("automation-trigger-connection-0-conn-1");
    typeText("automation-trigger-pattern-0", "ERROR \\d+");
    click("automation-trigger-regex-0");
    typeText("automation-trigger-cooldown-0", "30");
    typeText("automation-trigger-max-fires-0", "2");
    expect(await savedTriggers()).toEqual([
      {
        kind: "on-output-match",
        connectionIds: ["conn-1"],
        pattern: "ERROR \\d+",
        isRegex: true,
        cooldownMs: 30_000,
        maxFiresPerSession: 2,
      },
    ]);
    click("automation-trigger-regex-0");
    typeText("automation-trigger-cooldown-0", "");
    typeText("automation-trigger-max-fires-0", "");
    expect(await savedTriggers()).toEqual([
      { kind: "on-output-match", connectionIds: ["conn-1"], pattern: "ERROR \\d+" },
    ]);
  });

  it("names a bad pattern once it was edited and left, not before (#5917)", async () => {
    await open();
    await add("on-output-match");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    click("automation-trigger-regex-0");
    typeText("automation-trigger-pattern-0", "(a+)+");
    leaveField(query("automation-trigger-pattern-0"));
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(query("automation-editor-save")?.hasAttribute("data-invalid")).toBe(true);
  });

  it("says what a step that waits for the user means for them (#6025)", async () => {
    editor = await mountEditor(
      automationWith([{ kind: "wait-for-user" }], {
        triggers: [{ kind: "on-connect", connectionIds: ["conn-1"] }],
      })
    );
    click("automation-editor-when-toggle");
    await flushAsync();
    expect(query("automation-editor-when-waits")?.textContent).toContain(
      "Step 1 waits for you. Started on connect, it ends after 5 minutes without Continue."
    );
    await chooseStep("0", "delete");
    expect(query("automation-editor-when-waits")).toBeNull();
  });

  it("offers no trigger that can never start it without its reason", async () => {
    await open([{ kind: "on-output-match", connectionIds: ["conn-1"], pattern: "x" }], {
      steps: [{ kind: "wait-for-user" }],
    });
    expect(query("automation-editor-trigger-blocked-0")!.textContent).toBe(
      "Will not start it: step 1 waits for you."
    );
    expect(query("automation-editor-footer-note")!.textContent).toContain(
      "The trigger On output match will not work: step 1 waits for you."
    );
    act(() => {
      query("automation-editor-add-trigger")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });
    for (const kind of ["trigger-on-disconnect", "trigger-on-output-match", "schedule"]) {
      const entry = query(`automation-editor-add-${kind}`)!;
      expect(entry.hasAttribute("data-disabled")).toBe(true);
      expect(entry.textContent).toContain("Cannot start this: step 1 waits for you");
    }
    for (const kind of ["hotkey", "on-connect"]) {
      const entry = query(`automation-editor-add-trigger-${kind}`)!;
      expect(entry.hasAttribute("data-disabled")).toBe(false);
    }
  });

  it("shows the limits that apply as placeholders", async () => {
    await open([{ kind: "on-output-match", connectionIds: ["conn-1"], pattern: "x" }]);
    // A dimmed number alone read as a set value (#6183, editor-8): say it is the default.
    expect(query("automation-trigger-cooldown-0")).toHaveProperty("placeholder", "10 (default)");
    expect(query("automation-trigger-max-fires-0")).toHaveProperty("placeholder", "5 (default)");
    const text = () => query("automation-editor-trigger-0")!.textContent;
    expect(text()).toContain("At most 5 times until the terminal disconnects.");
    typeText("automation-trigger-max-fires-0", "7");
    expect(text()).toContain("At most 7 times until the terminal disconnects.");
  });

  it("keeps several triggers of one kind apart", async () => {
    const triggers: AutomationTrigger[] = [
      { kind: "on-disconnect", connectionIds: ["conn-1"] },
      { kind: "on-disconnect", connectionIds: ["conn-2"], when: "any" },
    ];
    await open(triggers);
    click("automation-trigger-connection-0-conn-2");
    expect(await savedTriggers()).toEqual([
      { kind: "on-disconnect", connectionIds: ["conn-1", "conn-2"] },
      triggers[1],
    ]);
  });

  it("removes a trigger and keeps the focus in the section", async () => {
    await open([{ kind: "hotkey", binding: "F8" }]);
    click("automation-editor-trigger-remove-0");
    expect(document.activeElement).toBe(query("automation-editor-add-trigger"));
    expect(await savedTriggers()).toEqual([]);
  });

  it("follows a renamed connection without counting it as an edit (#3603)", async () => {
    const events = installConnectionIdChangesHarness();
    await open([{ kind: "on-connect", connectionIds: ["conn-1", "x"] }]);
    events.emit([{ oldId: "conn-1", newId: "Prod/conn-1" }]);
    click("automation-editor-save");
    await flushAsync();
    expect(editor.onSave.mock.calls[0][0].automation).toBeNull();
    typeText("automation-editor-name", "x");
    expect(await savedTriggers()).toEqual([
      { kind: "on-connect", connectionIds: ["Prod/conn-1", "x"] },
    ]);
  });
});

describe("the Armed switch", () => {
  it("shows with any trigger, a hotkey too (#5818, slice 11)", async () => {
    await open();
    expect(query("automation-editor-armed")).toBeNull();
    await add("hotkey");
    expect(query("automation-editor-armed")?.getAttribute("aria-checked")).toBe("true");
  });

  it("says that off covers a hotkey", async () => {
    await open([{ kind: "hotkey", binding: "F8" }], { off: true });
    expect(query("automation-editor-when")?.textContent).toContain(
      "Nothing below starts it. You can still run it, and schedules have their own switch."
    );
  });

  it("is stored only while off", async () => {
    await open([{ kind: "on-connect", connectionIds: ["conn-1"] }]);
    click("automation-editor-armed");
    expect((await editor.save()).triggersEnabled).toBe(false);
  });

  it("arms again", async () => {
    await open([{ kind: "on-connect", connectionIds: ["conn-1"] }], { off: true });
    click("automation-editor-armed");
    expect(await editor.save()).not.toHaveProperty("triggersEnabled");
  });
});

describe("schedules", () => {
  it("are linked by what they do, with their own editor", async () => {
    useAppStore.setState({ schedules: [schedule] });
    await open();
    expect(query("automation-editor-schedule-s-1")?.textContent).toMatch(
      /Nightly: .*09:10.* on prod-web-1 · Off/
    );
    click("automation-editor-schedule-edit-s-1");
    expect(openScheduleEditor).toHaveBeenCalledWith({
      scheduleId: "s-1",
      fromAutomationEditor: { openerTestId: "automation-editor-schedule-edit-s-1" },
    });
  });

  it("open the section and count in its summary", async () => {
    useAppStore.setState({ schedules: [schedule] });
    await open();
    expect(query("automation-editor-when-toggle")?.textContent).toContain("1 schedule");
  });

  it("On a schedule… opens the schedule editor for a stored automation", async () => {
    await open();
    await chooseFrom("automation-editor-add-trigger", "automation-editor-add-schedule");
    expect(openScheduleEditor).toHaveBeenCalledWith({
      action: { kind: "automation", automationId: "a-1" },
      fromAutomationEditor: { openerTestId: "automation-editor-add-trigger" },
    });
  });

  it("wait for the save of a new automation, and can be taken back", async () => {
    await open([], { isNew: true });
    await chooseFrom("automation-editor-add-trigger", "automation-editor-add-schedule");
    expect(openScheduleEditor).not.toHaveBeenCalled();
    expect(query("automation-editor-schedule-pending")).not.toBeNull();
    click("automation-editor-schedule-pending-remove");
    expect(query("automation-editor-schedule-pending")).toBeNull();
    await chooseFrom("automation-editor-add-trigger", "automation-editor-add-schedule");
    await editor.save();
    expect(editor.onSave.mock.calls[0][0].schedule).toBe(true);
  });
});
