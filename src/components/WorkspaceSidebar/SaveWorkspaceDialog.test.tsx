import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SaveWorkspaceDialog } from "./SaveWorkspaceDialog";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function typeInto(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const baseProps = {
  tabGroupCount: 1,
  activeGroupName: "Group 1",
  onSave: () => {},
  onCancel: () => {},
};

describe("SaveWorkspaceDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders through the Modal primitive with token'd inputs", () => {
    render(<SaveWorkspaceDialog {...baseProps} />);
    expect(document.querySelector(".ui-modal")).toBeTruthy();
    const name = document.querySelector('[data-testid="save-workspace-name"]') as HTMLInputElement;
    expect(name).toBeTruthy();
    expect(name.classList.contains("ui-input")).toBe(true);
  });

  it("Save is disabled until a name is entered, then fires onSave", () => {
    const onSave = vi.fn();
    render(<SaveWorkspaceDialog {...baseProps} onSave={onSave} />);

    const saveBtn = document.querySelector(
      '[data-testid="save-workspace-confirm"]'
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    typeInto(
      document.querySelector('[data-testid="save-workspace-name"]') as HTMLInputElement,
      "  My Layout  "
    );
    typeInto(
      document.querySelector('[data-testid="save-workspace-description"]') as HTMLInputElement,
      "notes"
    );

    expect(saveBtn.disabled).toBe(false);
    act(() => saveBtn.click());
    expect(onSave).toHaveBeenCalledWith("My Layout", "all", "notes");
  });

  it("Cancel fires onCancel", () => {
    const onCancel = vi.fn();
    render(<SaveWorkspaceDialog {...baseProps} onCancel={onCancel} />);
    // The secondary footer button is Cancel.
    const buttons = Array.from(document.querySelectorAll(".ui-modal__foot button"));
    const cancel = buttons.find((b) => b.textContent === "Cancel") as HTMLButtonElement;
    act(() => cancel.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("shows the scope selector when there is more than one tab group", () => {
    render(<SaveWorkspaceDialog {...baseProps} tabGroupCount={2} />);
    expect(document.querySelector('[data-testid="save-workspace-scope"]')).toBeTruthy();
  });

  it("with an active workspace, Update leads and a hint explains the disabled Save as new (#6523)", () => {
    const onUpdate = vi.fn();
    render(<SaveWorkspaceDialog {...baseProps} updateName="sshtest" onUpdate={onUpdate} />);
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const update = q("save-workspace-update") as HTMLButtonElement;
    const saveNew = q("save-workspace-confirm") as HTMLButtonElement;

    // No name yet: Update is the primary action, Save as new is disabled with a reason.
    expect(update.classList.contains("ui-btn--primary")).toBe(true);
    expect(saveNew.classList.contains("ui-btn--primary")).toBe(false);
    expect(saveNew.disabled).toBe(true);
    const hint = q("save-workspace-new-name-hint");
    expect(hint?.textContent).toBe("Enter a new name to save a copy");
    expect(saveNew.getAttribute("aria-describedby")).toBe(hint?.id);

    // Typing a name makes Save as new the primary action and drops the hint.
    typeInto(q("save-workspace-name") as HTMLInputElement, "copy");
    expect(saveNew.disabled).toBe(false);
    expect(saveNew.classList.contains("ui-btn--primary")).toBe(true);
    expect(update.classList.contains("ui-btn--primary")).toBe(false);
    expect(q("save-workspace-new-name-hint")).toBeNull();
    expect(saveNew.hasAttribute("aria-describedby")).toBe(false);
  });

  it("shows no new-name hint without an active workspace", () => {
    render(<SaveWorkspaceDialog {...baseProps} />);
    expect(document.querySelector('[data-testid="save-workspace-new-name-hint"]')).toBeNull();
  });

  describe("Update carries the dialog's fields (#6558)", () => {
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;

    function submitForm() {
      const form = q("save-workspace-form") as HTMLFormElement;
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
    }

    it("pre-fills Description with the active workspace's description", () => {
      render(
        <SaveWorkspaceDialog
          {...baseProps}
          updateName="sshtest"
          updateDescription="Lab hosts"
          onUpdate={vi.fn()}
        />
      );
      expect((q("save-workspace-description") as HTMLInputElement).value).toBe("Lab hosts");
    });

    it("does not pre-fill Description without an active workspace", () => {
      render(<SaveWorkspaceDialog {...baseProps} updateDescription="Lab hosts" />);
      expect((q("save-workspace-description") as HTMLInputElement).value).toBe("");
    });

    it("passes the typed description and the Capture choice to onUpdate", () => {
      const onUpdate = vi.fn();
      render(
        <SaveWorkspaceDialog
          {...baseProps}
          tabGroupCount={2}
          updateName="sshtest"
          updateDescription="Lab hosts"
          onUpdate={onUpdate}
        />
      );
      typeInto(q("save-workspace-description") as HTMLInputElement, "  New notes  ");
      act(() => (q("save-workspace-scope-active") as HTMLElement).click());
      act(() => (q("save-workspace-update") as HTMLButtonElement).click());
      expect(onUpdate).toHaveBeenCalledWith("active", "New notes");
    });

    it("passes an emptied description as undefined so Update clears it", () => {
      const onUpdate = vi.fn();
      render(
        <SaveWorkspaceDialog
          {...baseProps}
          updateName="sshtest"
          updateDescription="Lab hosts"
          onUpdate={onUpdate}
        />
      );
      typeInto(q("save-workspace-description") as HTMLInputElement, "");
      act(() => (q("save-workspace-update") as HTMLButtonElement).click());
      expect(onUpdate).toHaveBeenCalledWith("all", undefined);
    });

    it("Enter runs Update while no new name is typed", () => {
      const onUpdate = vi.fn();
      const onSave = vi.fn();
      render(
        <SaveWorkspaceDialog
          {...baseProps}
          onSave={onSave}
          updateName="sshtest"
          updateDescription="Lab hosts"
          onUpdate={onUpdate}
        />
      );
      const update = q("save-workspace-update") as HTMLButtonElement;
      expect(update.type).toBe("submit");
      submitForm();
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(onUpdate).toHaveBeenCalledWith("all", "Lab hosts");
      expect(onSave).not.toHaveBeenCalled();
    });

    it("Enter runs Save as new once a name is typed", () => {
      const onUpdate = vi.fn();
      const onSave = vi.fn();
      render(
        <SaveWorkspaceDialog
          {...baseProps}
          onSave={onSave}
          updateName="sshtest"
          onUpdate={onUpdate}
        />
      );
      typeInto(q("save-workspace-name") as HTMLInputElement, "copy");
      expect((q("save-workspace-update") as HTMLButtonElement).type).toBe("button");
      submitForm();
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith("copy", "all", undefined);
      expect(onUpdate).not.toHaveBeenCalled();
    });
  });
});
