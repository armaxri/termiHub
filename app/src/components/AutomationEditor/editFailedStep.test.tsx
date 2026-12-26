/**
 * From a failed run to the step that failed (#8295): the editor's `open` names
 * a step, the editor lands on it (opened with the steps around it, in view,
 * focused, why it failed at its top), and the History and the toast offer
 * "Edit step N".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { HistoryRunDetails } from "@/components/AutomationSidebar/HistoryRunDetails";
import { useAppStore } from "@/store/appStore";
import { failedRunActions } from "@/store/slices/automationRunActions";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import {
  automationWith,
  mountEditor,
  query,
  typeText,
  type EditorHarness,
} from "@/test/automationEditorHarness";
import { withTooltip } from "@/test/tooltip";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { AutomationEditorHost } from "./AutomationEditorHost";
import { useAutomationEditor } from "./automationEditorStore";

const nested = automationWith([
  { kind: "send-command", command: "make deploy" },
  {
    kind: "conditional",
    condition: { left: "a", op: "eq", right: "a" },
    then: [
      { kind: "wait", delayMs: 500 },
      { kind: "wait-for-output", pattern: "deployed", timeoutMs: 5_000 },
    ],
  },
  { kind: "send-command", command: "echo done" },
]);

const failedRun: AutomationRun = {
  id: "r1",
  automationId: nested.id,
  automationName: nested.name,
  startedAt: "2026-02-01T10:00:00Z",
  endedAt: "2026-02-01T10:00:05Z",
  status: "failed",
  stepsCompleted: 1,
  total: 3,
  failedStepIndex: 1,
  failure: { kind: "outputTimeout", pattern: "deployed", isRegex: false, timeoutMs: 5_000 },
  origin: "manual",
};

let container: HTMLDivElement;
let root: Root;
let editor: EditorHarness | null = null;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState(automationLibraryState([nested]));
  useAutomationEditor.setState(useAutomationEditor.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  editor?.unmount();
  editor = null;
  act(() => root.unmount());
  container.remove();
});

describe("the editor's open with a step (#8295)", () => {
  it("keeps the step it was asked to open on", () => {
    useAutomationEditor.getState().open(nested, false, { step: { path: "1-then-1", note: "x" } });
    expect(useAutomationEditor.getState().editing).toEqual({
      automation: nested,
      isNew: false,
      step: { path: "1-then-1", note: "x" },
    });
  });

  it("opens without one as before", () => {
    useAutomationEditor.getState().open(nested, false);
    expect(useAutomationEditor.getState().editing).toEqual({ automation: nested, isNew: false });
  });
});

describe("the editor opened on a nested step (#8295)", () => {
  it("opens it and its parent, focuses its field and shows why until it is edited", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    editor = await mountEditor(nested, {
      step: { path: "1-then-1", note: "Waited 5 s for “deployed”." },
    });
    // The parent and the step are open; the others stay one line each.
    expect(query("automation-editor-step-body-1")).not.toBeNull();
    expect(query("automation-editor-step-body-1-then-1")).not.toBeNull();
    expect(query("automation-editor-step-body-0")).toBeNull();
    expect(query("automation-editor-step-body-1-then-0")).toBeNull();
    expect(query("automation-editor-step-body-2")).toBeNull();
    // In view, its first field focused.
    const row = query("automation-editor-step-1-then-1")!;
    expect(row.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe("INPUT");
    expect(scrolled).toHaveBeenCalled();
    expect(query("automation-editor-step-failed-1-then-1")?.textContent).toBe(
      "Failed in the last run: Waited 5 s for “deployed”."
    );
    typeText("automation-editor-wfo-pattern-1-then-1", "deployed!");
    expect(query("automation-editor-step-failed-1-then-1")).toBeNull();
  });

  it("opens at the top when the step is not there any more", async () => {
    editor = await mountEditor(nested, { step: { path: "7", note: "gone" } });
    expect(document.querySelector(".automation-step__body")).toBeNull();
    expect(document.querySelector('[data-testid^="automation-editor-step-failed-"]')).toBeNull();
  });
});

describe("Edit step N from a failed run (#8295)", () => {
  it("History's run details open the editor on the failed step", () => {
    act(() => root.render(withTooltip(<HistoryRunDetails run={failedRun} id="details-r1" />)));
    const edit = query("automation-run-edit-r1")!;
    expect(edit.textContent).toBe("Edit step 2");
    act(() => edit.click());
    expect(useAutomationEditor.getState().editing?.step).toEqual({
      path: "1",
      note: "Waited 5 s for “deployed”, but it never appeared.",
    });
  });

  it("History offers plain Edit once the automation changed since the run", () => {
    useAppStore.setState(
      automationLibraryState([{ ...nested, updatedAt: "2026-03-01T00:00:00Z" }])
    );
    act(() => root.render(withTooltip(<HistoryRunDetails run={failedRun} id="details-r1" />)));
    expect(query("automation-run-edit-r1")?.textContent).toBe("Edit");
  });

  it("the toast's Edit step N opens the editor there", () => {
    act(() => root.render(withTooltip(<AutomationEditorHost />)));
    const actions = failedRunActions(nested.id, {
      again: true,
      fixInStep: true,
      step: { path: "1", note: "why" },
    });
    expect(actions.link?.label).toBe("Edit step 2");
    expect(actions).not.toHaveProperty("cancel");
    act(() => actions.link?.onClick());
    expect(useAutomationEditor.getState().editing?.step).toEqual({ path: "1", note: "why" });
    expect(query("automation-editor-step-body-1")).not.toBeNull();
  });
});

describe("Edit step N.M from a run that failed inside a container (#8326)", () => {
  const innerRun: AutomationRun = { ...failedRun, id: "r2", failedStepPath: "1-then-1" };

  it("History's run details name and open the inner step", () => {
    act(() => root.render(withTooltip(<HistoryRunDetails run={innerRun} id="details-r2" />)));
    const edit = query("automation-run-edit-r2")!;
    expect(edit.textContent).toBe("Edit step 2.2");
    act(() => edit.click());
    expect(useAutomationEditor.getState().editing?.step).toEqual({
      path: "1-then-1",
      note: "Waited 5 s for “deployed”, but it never appeared.",
    });
  });

  it("History falls back to the container when the inner step is not there", () => {
    const gone = { ...failedRun, id: "r3", failedStepPath: "1-else-4" };
    act(() => root.render(withTooltip(<HistoryRunDetails run={gone} id="details-r3" />)));
    expect(query("automation-run-edit-r3")?.textContent).toBe("Edit step 2");
  });

  it("the toast's Edit step N.M opens the container and the inner step", () => {
    act(() => root.render(withTooltip(<AutomationEditorHost />)));
    const actions = failedRunActions(nested.id, {
      again: true,
      fixInStep: true,
      step: { path: "1-then-1", note: "why" },
    });
    expect(actions.link?.label).toBe("Edit step 2.2");
    act(() => actions.link?.onClick());
    expect(query("automation-editor-step-body-1")).not.toBeNull();
    expect(query("automation-editor-step-body-1-then-1")).not.toBeNull();
    expect(query("automation-editor-step-failed-1-then-1")?.textContent).toBe(
      "Failed in the last run: why"
    );
  });
});
