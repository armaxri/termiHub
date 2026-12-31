/**
 * The dialog's empty pickers each name the next step (#9987): a fresh profile
 * has no automation and no saved connection, and the dialog says which is
 * missing and offers to make it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { SavedConnection } from "@/types/connection";
import type { Automation } from "@/types/generated/Automation";
import { ScheduleEditorDialog } from "./ScheduleEditorDialog";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
const query = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const automation: Automation = {
  id: "wf-1",
  name: "Health check",
  tags: [],
  steps: [{ kind: "send-command", command: "uptime" }],
  triggers: [],
  createdAt: "",
  updatedAt: "",
};
const connection: SavedConnection = {
  id: "c1",
  name: "web-1",
  config: {} as never,
  folderId: null,
};

function render(props: {
  automations: Automation[];
  connections: SavedConnection[];
  onNewAutomation?: () => void;
  onNewConnection?: () => void;
}) {
  act(() => {
    root.render(
      withTooltip(
        <ScheduleEditorDialog
          open
          scheduleId="schedule-new"
          schedule={null}
          automations={props.automations}
          connections={props.connections}
          groups={[]}
          onOpenChange={vi.fn()}
          onSave={vi.fn()}
          onNewAutomation={props.onNewAutomation}
          onNewConnection={props.onNewConnection}
        />
      )
    );
  });
}

describe("ScheduleEditorDialog: the first step (#9987)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers New automation while there is none", () => {
    const onNewAutomation = vi.fn();
    render({ automations: [], connections: [connection], onNewAutomation });
    expect(query("schedule-editor-automation-note")!.textContent).toContain(
      "Make an automation first."
    );
    act(() => query("schedule-editor-new-automation")!.click());
    expect(onNewAutomation).toHaveBeenCalledOnce();
  });

  it("offers New connection while there is no saved connection", () => {
    const onNewConnection = vi.fn();
    render({ automations: [automation], connections: [], onNewConnection });
    expect(query("schedule-editor-connections-empty")!.textContent).toContain(
      "A schedule runs on saved connections."
    );
    act(() => query("schedule-editor-new-connection")!.click());
    expect(onNewConnection).toHaveBeenCalledOnce();
  });

  it("offers neither step while both exist", () => {
    render({
      automations: [automation],
      connections: [connection],
      onNewAutomation: vi.fn(),
      onNewConnection: vi.fn(),
    });
    expect(query("schedule-editor-new-automation")).toBeNull();
    expect(query("schedule-editor-new-connection")).toBeNull();
  });
});
