/**
 * #7042: New schedule's name hint must not look like a filled-in value, and the
 * fields that are needed before it can be saved are marked at the fields, not
 * only in the footer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ScheduleEditorDialog } from "./ScheduleEditorDialog";
import { withTooltip } from "@/test/tooltip";
import { pick } from "@/test/automationEditorHarness";
import type { Automation } from "@/types/generated/Automation";
import type { SavedConnection } from "@/types/connection";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

const query = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const automations: Automation[] = [
  {
    id: "wf-1",
    name: "Health check",
    tags: [],
    steps: [{ kind: "send-command", command: "uptime" }],
    triggers: [],
    createdAt: "",
    updatedAt: "",
  },
];
const connections: SavedConnection[] = [
  { id: "c1", name: "web-1", config: {} as never, folderId: null },
];

function render() {
  act(() => {
    root.render(
      withTooltip(
        <ScheduleEditorDialog
          open
          scheduleId="schedule-new"
          schedule={null}
          initialAction={{ kind: "automation", automationId: "wf-1" }}
          automations={automations}
          connections={connections}
          groups={[]}
          onOpenChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    );
  });
}

/** The visible label texts of the fields marked required. */
const requiredLabels = () =>
  [...document.querySelectorAll(".ui-field__required")].map((marker) =>
    marker.parentElement?.textContent?.replace("*", "").trim()
  );

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ScheduleEditorDialog required fields (#7042)", () => {
  it("starts with an empty name and a hint that cannot pass for a value", () => {
    render();
    const name = query("schedule-editor-name") as HTMLInputElement;
    expect(name.value).toBe("");
    // Not the picked automation's name: that read as an already given name.
    expect(name.placeholder).toBe("e.g. Nightly health check");
    expect(name.placeholder).not.toContain("Health check, daily");
    expect(name.getAttribute("aria-required")).toBe("true");
  });

  it("marks the fields that must be given before it can be saved", () => {
    render();
    expect(requiredLabels()).toEqual([
      "Name",
      "Automation",
      "Connections",
      "If a connection is closed",
    ]);
  });

  it("marks the broadcast group and the days when those are shown", async () => {
    render();
    await pick("schedule-editor-targets-kind", "Broadcast group");
    await pick("schedule-editor-rule-kind", "Weekly");
    expect(requiredLabels()).toContain("Broadcast group");
    expect(requiredLabels()).toContain("Days");
    expect(requiredLabels()).not.toContain("Connections");
  });
});
