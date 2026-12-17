import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { useAppStore } from "@/store/appStore";
import {
  AUTOMATION_SECTIONS,
  automationSectionOpen,
  showHistoryInSidebar,
  showSchedulesInSidebar,
  useAutomationSectionOpen,
  useAutomationSections,
  type AutomationSection,
} from "./automationSections";

let container: HTMLDivElement;
let root: Root;
let open: boolean;

/** Exposes the hook's result to the test. */
function Probe({ section }: { section: AutomationSection }) {
  open = useAutomationSectionOpen(section);
  return null;
}

const actions = () => useAutomationSections.getState();
const choices = () => useSidebarSections.getState().choices;

beforeEach(() => {
  useAutomationSections.setState(useAutomationSections.getInitialState());
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  useAppStore.setState(useAppStore.getInitialState());
});

describe("the Automations sections in the one sidebar sections store (#7945)", () => {
  it("starts with the list open and History and Schedules closed", () => {
    expect(automationSectionOpen("list")).toBe(true);
    expect(automationSectionOpen("history")).toBe(false);
    expect(automationSectionOpen("schedules")).toBe(false);
    expect(choices()).toEqual({});
  });

  it("keeps each toggle under its id in the shared store", () => {
    actions().setListOpen(false);
    actions().setSchedulesOpen(true);
    expect(choices()[AUTOMATION_SECTIONS.list.id]).toMatchObject({ open: false });
    expect(choices()["automations.list"]).toMatchObject({ open: false });
    expect(choices()["automations.schedules"]).toMatchObject({ open: true });
  });

  it("follows a choice made through the shared store", () => {
    act(() => root.render(<Probe section="history" />));
    expect(open).toBe(false);
    act(() => useSidebarSections.getState().setOpen("automations.history", true));
    expect(open).toBe(true);
  });

  it("keeps a section's state when the view is switched away and back", () => {
    act(() => root.render(<Probe section="list" />));
    act(() => actions().setListOpen(false));
    expect(open).toBe(false);
    act(() => root.render(<></>));
    act(() => root.render(<Probe section="list" />));
    expect(open).toBe(false);
  });

  it("opens one of History and Schedules at a time", () => {
    actions().setHistoryOpen(true);
    actions().setSchedulesOpen(true);
    expect(automationSectionOpen("schedules")).toBe(true);
    expect(automationSectionOpen("history")).toBe(false);
    actions().setHistoryOpen(true);
    expect(automationSectionOpen("history")).toBe(true);
    expect(automationSectionOpen("schedules")).toBe(false);
  });

  it("marks the history seen when an open History closes (#6448)", () => {
    actions().setHistoryOpen(false);
    expect(actions().historySeenAt).toBeNull();
    actions().setHistoryOpen(true);
    expect(actions().historySeenAt).toBeNull();
    actions().setHistoryOpen(false);
    expect(actions().historySeenAt).not.toBeNull();
  });

  it("marks the history seen when Schedules opens over it", () => {
    actions().setHistoryOpen(true);
    actions().setSchedulesOpen(true);
    expect(actions().historySeenAt).not.toBeNull();
  });

  it("opens a closed list on a save", () => {
    actions().setListOpen(false);
    actions().markSaved("a");
    expect(automationSectionOpen("list")).toBe(true);
    expect(actions().saved).toEqual({ id: "a", seq: 1 });
  });

  it("shows the Schedules from elsewhere", () => {
    actions().setHistoryOpen(true);
    showSchedulesInSidebar();
    expect(automationSectionOpen("schedules")).toBe(true);
    expect(automationSectionOpen("history")).toBe(false);
    expect(actions().schedulesRevealed).toBe(1);
    expect(useAppStore.getState().sidebarView).toBe("automations");
  });

  it("shows one automation's History from elsewhere", () => {
    actions().setSchedulesOpen(true);
    showHistoryInSidebar("wf-1");
    expect(automationSectionOpen("history")).toBe(true);
    expect(automationSectionOpen("schedules")).toBe(false);
    expect(actions().historyAutomationId).toBe("wf-1");
  });
});
