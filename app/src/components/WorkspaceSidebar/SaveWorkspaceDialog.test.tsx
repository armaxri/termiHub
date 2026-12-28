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

  it("with an active workspace, Save as new leads and the footer says why it is disabled (#6523, #9417, #9802)", () => {
    const onUpdate = vi.fn();
    render(<SaveWorkspaceDialog {...baseProps} updateName="sshtest" onUpdate={onUpdate} />);
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const update = q("save-workspace-update") as HTMLButtonElement;
    const saveNew = q("save-workspace-confirm") as HTMLButtonElement;

    // No name yet: Save as new is the disabled primary with a reason; Update
    // is never the primary, since it overwrites the active workspace (#9417).
    expect(update.classList.contains("ui-btn--primary")).toBe(false);
    expect(saveNew.classList.contains("ui-btn--primary")).toBe(true);
    expect(saveNew.disabled).toBe(true);
    const status = q("save-workspace-still-needed");
    expect(status?.textContent).toBe("Still needed: a name");
    expect(saveNew.getAttribute("aria-describedby")).toBe(status?.id);

    // Typing a name makes Save as new the primary action and drops the line.
    typeInto(q("save-workspace-name") as HTMLInputElement, "copy");
    expect(saveNew.disabled).toBe(false);
    expect(saveNew.classList.contains("ui-btn--primary")).toBe(true);
    expect(update.classList.contains("ui-btn--primary")).toBe(false);
    expect(q("save-workspace-still-needed")).toBeNull();
    expect(saveNew.hasAttribute("aria-describedby")).toBe(false);
  });

  // #9802: "Save as new" says why Save is off, like every other editor.
  it("says what is still needed in Save as new mode, in the footer status row", () => {
    render(<SaveWorkspaceDialog {...baseProps} mode="new" />);
    const status = document.querySelector('[data-testid="save-workspace-still-needed"]');
    expect(status?.textContent).toBe("Still needed: a name");
    expect(status?.closest(".ui-modal__foot-status")).toBeTruthy();
    const saveBtn = document.querySelector(
      '[data-testid="save-workspace-confirm"]'
    ) as HTMLButtonElement;
    expect(saveBtn.getAttribute("aria-describedby")).toBe(status?.id);
  });

  it("the still-needed link focuses the Name field", () => {
    render(<SaveWorkspaceDialog {...baseProps} mode="new" />);
    const name = document.querySelector('[data-testid="save-workspace-name"]') as HTMLInputElement;
    act(() => name.blur());
    const link = document.querySelector(
      '[data-testid="save-workspace-still-needed-name"]'
    ) as HTMLElement;
    act(() => link.click());
    expect(document.activeElement).toBe(name);
  });

  it("a whitespace-only name still counts as missing", () => {
    render(<SaveWorkspaceDialog {...baseProps} mode="new" />);
    typeInto(
      document.querySelector('[data-testid="save-workspace-name"]') as HTMLInputElement,
      "   "
    );
    expect(document.querySelector('[data-testid="save-workspace-still-needed"]')).toBeTruthy();
  });

  it("draws Name and Description with the shared Field", () => {
    render(<SaveWorkspaceDialog {...baseProps} mode="new" />);
    const fields = Array.from(document.querySelectorAll(".save-workspace-dialog__form .ui-field"));
    const labels = fields.map((f) => f.querySelector(".ui-field__label")?.textContent);
    expect(labels).toEqual(["Name", "Description"]);
    const nameLabel = fields[0].querySelector("label") as HTMLLabelElement;
    expect(nameLabel.htmlFor).toBe("ws-save-name");
  });

  // #9802: a taken name warns before Save; the Overwrite confirm stays the second step.
  describe("taken-name warning", () => {
    const taken = (name: string) => name.trim().toLowerCase() === "sshtest";

    it("warns under Name while it matches an existing workspace", () => {
      const onSave = vi.fn();
      render(<SaveWorkspaceDialog {...baseProps} mode="new" nameTaken={taken} onSave={onSave} />);
      const name = document.querySelector(
        '[data-testid="save-workspace-name"]'
      ) as HTMLInputElement;
      expect(document.querySelector('[data-testid="save-workspace-name-taken"]')).toBeNull();

      typeInto(name, " SSHTest ");
      const hint = document.querySelector('[data-testid="save-workspace-name-taken"]');
      expect(hint?.textContent).toBe(
        "A workspace named “SSHTest” exists. Saving will ask to replace it."
      );
      expect(hint?.classList.contains("ui-field__hint--warning")).toBe(true);
      expect(name.getAttribute("aria-describedby")).toBe(hint?.id);

      // Save stays on: it goes on to the Overwrite confirm.
      const saveBtn = document.querySelector(
        '[data-testid="save-workspace-confirm"]'
      ) as HTMLButtonElement;
      expect(saveBtn.disabled).toBe(false);
      act(() => saveBtn.click());
      expect(onSave).toHaveBeenCalledWith("SSHTest", "all", undefined);

      typeInto(name, "fresh");
      expect(document.querySelector('[data-testid="save-workspace-name-taken"]')).toBeNull();
      expect(name.hasAttribute("aria-describedby")).toBe(false);
    });

    it("shows no warning without a nameTaken check", () => {
      render(<SaveWorkspaceDialog {...baseProps} mode="new" />);
      typeInto(
        document.querySelector('[data-testid="save-workspace-name"]') as HTMLInputElement,
        "sshtest"
      );
      expect(document.querySelector('[data-testid="save-workspace-name-taken"]')).toBeNull();
    });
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

    it("Enter does not run Update while no new name is typed (#9417)", () => {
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
      expect(update.type).toBe("button");
      submitForm();
      expect(onUpdate).not.toHaveBeenCalled();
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

  describe('"new" mode: Save as new workspace (#9417)', () => {
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

    function submitForm() {
      const form = q("save-workspace-form") as HTMLFormElement;
      act(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
    }

    function renderNew(onSave = vi.fn(), onUpdate = vi.fn()) {
      render(
        <SaveWorkspaceDialog
          {...baseProps}
          mode="new"
          onSave={onSave}
          updateName="sshtest"
          updateDescription="Lab hosts"
          onUpdate={onUpdate}
        />
      );
      return { onSave, onUpdate };
    }

    it("offers no Update, starts with empty fields and says what it does", () => {
      renderNew();
      expect(q("save-workspace-update")).toBeNull();
      expect((q("save-workspace-name") as HTMLInputElement).value).toBe("");
      expect((q("save-workspace-description") as HTMLInputElement).value).toBe("");
      expect(q("save-workspace-dialog")!.textContent).toContain("Save as new workspace");
      const save = q("save-workspace-confirm") as HTMLButtonElement;
      expect(save.textContent).toBe("Save");
      expect(save.classList.contains("ui-btn--primary")).toBe(true);
    });

    it("Enter with an empty name does nothing", () => {
      const { onSave, onUpdate } = renderNew();
      submitForm();
      expect(onSave).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("Enter with a name saves a new workspace", () => {
      const { onSave, onUpdate } = renderNew();
      typeInto(q("save-workspace-name") as HTMLInputElement, "copy");
      submitForm();
      expect(onSave).toHaveBeenCalledWith("copy", "all", undefined);
      expect(onUpdate).not.toHaveBeenCalled();
    });
  });
});
