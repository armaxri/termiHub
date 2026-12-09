import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { useAutomationEditor } from "@/components/AutomationEditor/automationEditorStore";
import type { Automation } from "@/types/generated/Automation";
import { ConnectionAutomationsLine } from "./ConnectionAutomationsLine";

function onConnect(id: string, name: string, armed = true): Automation {
  return {
    id,
    name,
    tags: [],
    steps: [],
    triggers: [{ kind: "on-connect", connectionIds: ["build-box"] }],
    triggersEnabled: armed ? undefined : false,
    createdAt: "",
    updatedAt: "",
  };
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

describe("ConnectionAutomationsLine (#7159)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAutomationEditor.setState({ editing: null, aside: false });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(connectionId: string) {
    act(() => root.render(React.createElement(ConnectionAutomationsLine, { connectionId })));
  }

  it("names the armed automations that run when it connects", () => {
    useAppStore.setState({
      automations: [onConnect("a1", "Nightly cleanup"), onConnect("a2", "Disarmed", false)],
    });
    render("build-box");
    expect(q("connection-editor-connect-automations").textContent).toBe(
      "When it connects: runs “Nightly cleanup”"
    );
  });

  it("opens the automation's editor from its name", () => {
    const automation = onConnect("a1", "Nightly cleanup");
    useAppStore.setState({ automations: [automation] });
    render("build-box");
    act(() => q("connection-editor-connect-automation-a1").click());
    expect(useAutomationEditor.getState().editing).toEqual({ automation, isNew: false });
  });

  it("renders nothing when nothing runs on connect", () => {
    useAppStore.setState({ automations: [onConnect("a1", "Nightly cleanup")] });
    render("other");
    expect(q("connection-editor-connect-automations")).toBeNull();
  });
});
