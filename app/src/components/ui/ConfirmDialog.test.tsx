import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ConfirmDialog, ConfirmName } from "./ConfirmDialog";
import { Select } from "./Select";
import { installResizeObserverMock } from "@/test/resizeObserver";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

/** The "don't ask again" control rendered in the dialog body. */
function dontAskAgain(): HTMLButtonElement {
  return document.querySelector(
    '[data-testid="confirm-dialog-dont-ask-again"]'
  ) as HTMLButtonElement;
}

describe("ConfirmDialog", () => {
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

  it("renders nothing when closed", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open={false}
        title="T"
        message="M"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(document.querySelector('[data-testid="confirm-dialog-confirm"]')).toBeNull();
  });

  it("shows title, message, and custom labels", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Kill everything?"
        message="This stops 3 sessions."
        confirmLabel="Kill All"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        data-testid="my-confirm"
      />
    );
    const dialog = document.querySelector('[data-testid="my-confirm"]');
    expect(dialog?.textContent).toContain("Kill everything?");
    expect(dialog?.textContent).toContain("This stops 3 sessions.");
    expect(document.querySelector('[data-testid="confirm-dialog-confirm"]')?.textContent).toContain(
      "Kill All"
    );
  });

  it("fires onConfirm when the confirm button is clicked", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    act(() => {
      (document.querySelector('[data-testid="confirm-dialog-confirm"]') as HTMLElement).click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("renders secondary actions after Cancel; Enter on one never confirms (#6521)", () => {
    const onConfirm = vi.fn();
    const onSkip = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        cancelLabel="Cancel upload"
        secondaryActions={[{ label: "Skip", onClick: onSkip, testId: "confirm-dialog-skip" }]}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    const skip = document.querySelector('[data-testid="confirm-dialog-skip"]') as HTMLElement;
    const cancel = document.querySelector('[data-testid="confirm-dialog-cancel"]') as HTMLElement;
    expect(skip.textContent).toBe("Skip");
    expect(cancel.compareDocumentPosition(skip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => {
      skip.focus();
      skip.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).not.toHaveBeenCalled();
    act(() => skip.click());
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("says why a secondary action is off and ties it to the button (#8365)", () => {
    const onSkip = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        secondaryActions={[
          {
            label: "Skip",
            onClick: onSkip,
            testId: "confirm-dialog-skip",
            disabledReason: "Nothing to skip.",
          },
        ]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const skip = document.querySelector('[data-testid="confirm-dialog-skip"]') as HTMLButtonElement;
    const reason = document.querySelector(
      '[data-testid="confirm-dialog-skip-reason"]'
    ) as HTMLElement;
    // Off with a reason (#9023): focusable, inert, its reason in the foot-note.
    expect(skip.disabled).toBe(false);
    expect(skip.getAttribute("aria-disabled")).toBe("true");
    expect(reason.textContent).toBe("Nothing to skip.");
    expect(reason.closest(".ui-modal__foot-note")).not.toBeNull();
    expect(skip.getAttribute("aria-describedby")).toBe(reason.id);
    act(() => skip.focus());
    expect(document.activeElement).toBe(skip);
    act(() => skip.click());
    expect(onSkip).not.toHaveBeenCalled();
  });

  it("renders a secondary action's full literal test id as given (#8693)", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        testIdBase="file-editor-conflict-save"
        secondaryActions={[
          { label: "Compare", onClick: vi.fn(), testId: "file-editor-conflict-save-compare" },
          { label: "Other", onClick: vi.fn() },
        ]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(
      document.querySelector('[data-testid="file-editor-conflict-save-compare"]')?.textContent
    ).toBe("Compare");
    // Without a test id, the button falls back to `${testIdBase}-secondary-<index>`.
    expect(
      document.querySelector('[data-testid="file-editor-conflict-save-secondary-1"]')?.textContent
    ).toBe("Other");
  });

  it("keeps a name in the title on one line (#8365)", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title={
          <>
            Paste 3 lines into <ConfirmName text="router-1" />?
          </>
        }
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        data-testid="named-confirm"
      />
    );
    const name = document.querySelector('[data-testid="named-confirm"] .ui-confirm__name');
    expect(name?.textContent).toBe("router-1");
    expect(document.querySelector('[data-testid="named-confirm"]')?.textContent).toContain(
      "Paste 3 lines into router-1?"
    );
  });

  it("fires onCancel when the cancel button is clicked", () => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />
    );
    act(() => {
      (document.querySelector('[data-testid="confirm-dialog-cancel"]') as HTMLElement).click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("renders a children body slot between the message and the action row", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Save host"
        message="Give it a name."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        data-testid="my-confirm"
      >
        <input data-testid="body-field" defaultValue="Office NAS" />
      </ConfirmDialog>
    );
    const dialog = document.querySelector('[data-testid="my-confirm"]');
    // Message stays; the body slot renders alongside it.
    expect(dialog?.textContent).toContain("Give it a name.");
    const field = document.querySelector('[data-testid="body-field"]');
    expect(field).toBeTruthy();
    // The body slot renders above the action row.
    const confirmBtn = document.querySelector('[data-testid="confirm-dialog-confirm"]');
    expect(
      field!.compareDocumentPosition(confirmBtn!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("renders at the default modal width unless a size is given (#6547)", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Replace?"
        message="It exists."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        data-testid="my-confirm"
      />
    );
    const dialog = document.querySelector('[data-testid="my-confirm"]')!;
    expect(dialog.classList.contains("ui-modal")).toBe(true);
    expect(dialog.classList.contains("ui-modal--lg")).toBe(false);
  });

  it("forwards size=lg to the modal so a wide action row fits one line (#6547)", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        size="lg"
        title="Replace?"
        message="It exists."
        secondaryActions={[{ label: "Skip", onClick: vi.fn(), testId: "confirm-dialog-skip" }]}
        alternateAction={{ label: "Keep both", onClick: vi.fn() }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        data-testid="my-confirm"
      />
    );
    const dialog = document.querySelector('[data-testid="my-confirm"]')!;
    expect(dialog.classList.contains("ui-modal--lg")).toBe(true);
    // All four actions still render in the one footer.
    const foot = dialog.querySelector(".ui-modal__foot")!;
    expect(foot.querySelectorAll("button")).toHaveLength(4);
  });

  it("renders a children-only body with no message", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Save host"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        data-testid="my-confirm"
      >
        <input data-testid="body-field" />
      </ConfirmDialog>
    );
    expect(document.querySelector('[data-testid="body-field"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="confirm-dialog-confirm"]')).toBeTruthy();
  });

  it("disables the confirm button when confirmDisabled is set", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Save host"
        confirmDisabled
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <input data-testid="body-field" />
      </ConfirmDialog>
    );
    const confirmBtn = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]'
    ) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
  });

  it("disables the confirm button and says why with confirmDisabledReason (#8439)", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Reopen?"
        confirmDisabledReason="Tick at least one tab to reopen it."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const confirmBtn = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]'
    ) as HTMLButtonElement;
    const reason = document.querySelector(
      '[data-testid="confirm-dialog-confirm-reason"]'
    ) as HTMLElement;
    // Off with a reason (#9023): Tab reaches it, and its reason is spoken.
    expect(confirmBtn.disabled).toBe(false);
    expect(confirmBtn.getAttribute("aria-disabled")).toBe("true");
    expect(reason.textContent).toBe("Tick at least one tab to reopen it.");
    expect(reason.closest(".ui-modal__foot-note")).not.toBeNull();
    expect(confirmBtn.getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("does not confirm on Enter while the confirm button is disabled (#8439)", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Reopen?"
        confirmDisabledReason="Tick at least one tab to reopen it."
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      >
        <input data-testid="body-field" />
      </ConfirmDialog>
    );
    const field = document.querySelector('[data-testid="body-field"]') as HTMLInputElement;
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("lets Tab reach an off confirm, which ignores Enter and clicks (#9023)", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="primary"
        open
        title="Reopen?"
        confirmDisabledReason="Tick at least one tab to reopen it."
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    const confirmBtn = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]'
    ) as HTMLButtonElement;
    act(() => confirmBtn.focus());
    expect(document.activeElement).toBe(confirmBtn);
    act(() => {
      confirmBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      confirmBtn.click();
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("renders no reason while the confirm button is on", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(document.querySelector('[data-testid="confirm-dialog-confirm-reason"]')).toBeNull();
  });

  it("renders the don't-ask-again checkbox and reports changes", () => {
    const onChange = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        dontAskAgain={{ checked: false, onChange }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const box = dontAskAgain();
    expect(box).toBeTruthy();
    act(() => box.click());
    expect(onChange).toHaveBeenCalledWith(true);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("says under the opt-out what it does from now on when given a hint (#8547)", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        dontAskAgain={{ checked: false, onChange: vi.fn(), hint: "From now on, X." }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const hint = document.querySelector(
      '[data-testid="confirm-dialog-dont-ask-again-hint"]'
    ) as HTMLElement;
    expect(hint.textContent).toBe("From now on, X.");
    expect(dontAskAgain().getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("draws no hint line without a hint", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        dontAskAgain={{ checked: false, onChange: vi.fn() }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(document.querySelector('[data-testid="confirm-dialog-dont-ask-again-hint"]')).toBeNull();
    expect(dontAskAgain().hasAttribute("aria-describedby")).toBe(false);
  });

  // The opt-out takes effect on Confirm, so it must read as a checkbox and not
  // as a switch — a switch tells the user it applied the moment it was flipped.
  it("exposes the don't-ask-again opt-out as a checkbox, not a switch", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        dontAskAgain={{ checked: false, onChange: vi.fn() }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const box = dontAskAgain();
    expect(box.getAttribute("role")).toBe("checkbox");
    expect(box.getAttribute("role")).not.toBe("switch");
    expect(box.classList.contains("ui-checkbox")).toBe(true);
    expect(box.getAttribute("aria-checked")).toBe("false");
  });

  it("reflects the checked state of the don't-ask-again opt-out", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        dontAskAgain={{ checked: true, onChange: vi.fn() }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(dontAskAgain().getAttribute("aria-checked")).toBe("true");
  });

  it("labels the don't-ask-again opt-out with the custom label", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        dontAskAgain={{ checked: false, onChange: vi.fn(), label: "Don't warn again" }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(dontAskAgain().getAttribute("aria-label")).toBe("Don't warn again");
    expect(document.querySelector(".ui-confirm__ask-again")?.textContent).toContain(
      "Don't warn again"
    );
  });

  // Clicking the wrapping <label> must reach the control exactly once: a label
  // around a button can forward the click and re-toggle it straight back.
  it("toggles once when the don't-ask-again label text is clicked", () => {
    const onChange = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        dontAskAgain={{ checked: false, onChange }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    act(() => (document.querySelector(".ui-confirm__ask-again span") as HTMLElement).click());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  describe("title accent icon (per variant)", () => {
    /** The title accent-icon wrapper, or null when the variant renders none. */
    function titleIcon(base = "confirm-dialog"): HTMLElement | null {
      return document.querySelector(`[data-testid="${base}-title-icon"]`);
    }

    it("renders no accent icon for the default variant", () => {
      render(
        <ConfirmDialog
          confirmVariant="danger"
          open
          title="T"
          message="M"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      expect(titleIcon()).toBeNull();
    });

    // Danger draws the failure glyph, warn the warning glyph: the two differ by
    // more than their tint (#8214).
    it("renders a danger-tinted failure octagon for variant=danger", () => {
      render(
        <ConfirmDialog
          confirmVariant="danger"
          open
          variant="danger"
          title="Delete"
          message="M"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      const icon = titleIcon();
      expect(icon).toBeTruthy();
      expect(icon!.classList.contains("ui-confirm__title-icon--danger")).toBe(true);
      expect(icon!.querySelector("svg")?.classList.contains("lucide-octagon-x")).toBe(true);
      expect(icon!.querySelector(".lucide-triangle-alert")).toBeNull();
    });

    it("renders a warning-tinted alert triangle for variant=warn", () => {
      render(
        <ConfirmDialog
          confirmVariant="danger"
          open
          variant="warn"
          title="Large scan"
          message="M"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      const icon = titleIcon();
      expect(icon).toBeTruthy();
      expect(icon!.classList.contains("ui-confirm__title-icon--warn")).toBe(true);
      expect(icon!.querySelector("svg")?.classList.contains("lucide-triangle-alert")).toBe(true);
      expect(icon!.querySelector(".lucide-octagon-x")).toBeNull();
    });

    // The WoL "save device" case: a default-variant dialog with a caller icon.
    it("renders a caller-supplied icon untinted on the default variant", () => {
      render(
        <ConfirmDialog
          confirmVariant="danger"
          open
          title="Save Wake-on-LAN Device"
          icon={<svg data-testid="my-icon" />}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        >
          <input data-testid="body-field" />
        </ConfirmDialog>
      );
      const icon = titleIcon();
      expect(icon).toBeTruthy();
      expect(icon!.classList.contains("ui-confirm__title-icon--default")).toBe(true);
      expect(icon!.querySelector('[data-testid="my-icon"]')).toBeTruthy();
    });

    // A caller icon overrides the variant's default glyph but keeps the tint.
    it("lets a caller icon override the variant default icon while keeping the tint", () => {
      render(
        <ConfirmDialog
          confirmVariant="danger"
          open
          variant="danger"
          title="Delete"
          message="M"
          icon={<svg data-testid="my-icon" />}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      const icon = titleIcon();
      expect(icon!.classList.contains("ui-confirm__title-icon--danger")).toBe(true);
      expect(icon!.querySelector('[data-testid="my-icon"]')).toBeTruthy();
      expect(icon!.querySelector(".lucide-octagon-x")).toBeNull();
    });

    it("derives the title-icon test id from testIdBase", () => {
      render(
        <ConfirmDialog
          confirmVariant="danger"
          open
          variant="danger"
          title="Delete"
          message="M"
          testIdBase="confirm-delete"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      expect(titleIcon("confirm-delete")).toBeTruthy();
      expect(titleIcon("confirm-dialog")).toBeNull();
    });
  });

  it("renders a caller-supplied confirmIcon inside the confirm button", () => {
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Update agent"
        message="M"
        confirmLabel="Update"
        confirmIcon={<svg data-testid="confirm-icon" />}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const confirmBtn = document.querySelector('[data-testid="confirm-dialog-confirm"]');
    expect(confirmBtn).toBeTruthy();
    // The icon renders inside the confirm button, before its label.
    expect(confirmBtn!.querySelector('[data-testid="confirm-icon"]')).toBeTruthy();
    expect(confirmBtn!.textContent).toContain("Update");
    // The confirm-button icon is distinct from the title accent icon.
    expect(document.querySelector('[data-testid="confirm-dialog-title-icon"]')).toBeNull();
  });

  // #6542: Enter on a focused body control with its own Enter/Space meaning
  // (here the opt-out checkbox) never confirms — ticking the box then pressing
  // Enter must not run a destructive confirm.
  it("does not confirm or tick the opt-out when Enter is pressed on it", () => {
    const onConfirm = vi.fn();
    const onChange = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        dontAskAgain={{ checked: true, onChange }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    const box = dontAskAgain();
    act(() => box.focus());
    act(() => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("does not confirm on Enter from a radio, switch or textarea in the body", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      >
        <button type="button" role="radio" aria-checked="true" data-testid="body-radio" />
        <button type="button" role="switch" aria-checked="false" data-testid="body-switch" />
        <textarea data-testid="body-textarea" />
        <button type="button" data-testid="body-button" />
      </ConfirmDialog>
    );
    for (const id of ["body-radio", "body-switch", "body-textarea", "body-button"]) {
      const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
      act(() => el.focus());
      act(() => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    }
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("still confirms on Enter from a single-line text input or the confirm button", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      >
        <input type="text" data-testid="body-input" />
      </ConfirmDialog>
    );
    const input = document.querySelector('[data-testid="body-input"]') as HTMLInputElement;
    act(() => input.focus());
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const confirmBtn = document.querySelector(
      '[data-testid="confirm-dialog-confirm"]'
    ) as HTMLButtonElement;
    act(() => confirmBtn.focus());
    act(() => {
      confirmBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it("never confirms on Enter when confirmOnEnter is false", () => {
    const onConfirm = vi.fn();
    const onChange = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        confirmOnEnter={false}
        dontAskAgain={{ checked: false, onChange }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    const box = dontAskAgain();
    act(() => box.focus());
    act(() => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).not.toHaveBeenCalled();
    // An explicit click still confirms.
    act(() => {
      (
        document.querySelector('[data-testid="confirm-dialog-confirm"]') as HTMLButtonElement
      ).click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
  // #3209: Enter on a Select in the body opens/chooses in the picker; it must
  // not also confirm the (possibly destructive) dialog.
  it("does not confirm when Enter is pressed on a select in the body", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="T"
        message="M"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      >
        <Select
          value="a"
          onChange={vi.fn()}
          options={[
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ]}
          data-testid="body-select"
        />
      </ConfirmDialog>
    );
    const trigger = document.querySelector('[data-testid="body-select"]') as HTMLButtonElement;
    act(() => trigger.focus());
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).not.toHaveBeenCalled();
    const option = document.querySelector('[role="option"]') as HTMLElement;
    act(() => {
      option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  describe("confirm button style follows the caller's confirmVariant (#9078)", () => {
    function confirmBtn(): HTMLElement {
      return document.querySelector('[data-testid="confirm-dialog-confirm"]') as HTMLElement;
    }

    it("draws a non-destructive confirm in the primary style, not danger", () => {
      render(
        <ConfirmDialog
          open
          title="Import workspaces?"
          message="Imports 2 workspaces."
          confirmLabel="Import"
          confirmVariant="primary"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      expect(confirmBtn().classList.contains("ui-btn--primary")).toBe(true);
      expect(confirmBtn().classList.contains("ui-btn--danger")).toBe(false);
    });

    it("keeps a destructive confirm in the danger style", () => {
      render(
        <ConfirmDialog
          open
          title="Delete connection?"
          message="This cannot be undone."
          confirmLabel="Delete"
          confirmVariant="danger"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      expect(confirmBtn().classList.contains("ui-btn--danger")).toBe(true);
      expect(confirmBtn().classList.contains("ui-btn--primary")).toBe(false);
    });
  });

  describe("danger confirms are alert dialogs (#6155)", () => {
    function dialog(): HTMLElement {
      return document.querySelector('[data-testid="confirm-dialog"]') as HTMLElement;
    }

    it("uses role=alertdialog with the message as the description for variant=danger", () => {
      render(
        <ConfirmDialog
          open
          variant="danger"
          title="Delete"
          message="This deletes 3 files."
          confirmVariant="primary"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          data-testid="confirm-dialog"
        />
      );
      expect(dialog().getAttribute("role")).toBe("alertdialog");
      const id = dialog().getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      expect(document.getElementById(id!)?.textContent).toBe("This deletes 3 files.");
    });

    it("treats a danger confirm button as a danger confirm", () => {
      render(
        <ConfirmDialog
          open
          title="Reset"
          message="Reset all settings?"
          confirmVariant="danger"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          data-testid="confirm-dialog"
        />
      );
      expect(dialog().getAttribute("role")).toBe("alertdialog");
    });

    it("keeps role=dialog for a non-destructive confirm", () => {
      render(
        <ConfirmDialog
          open
          title="Save"
          message="Save now?"
          confirmVariant="primary"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          data-testid="confirm-dialog"
        />
      );
      expect(dialog().getAttribute("role")).toBe("dialog");
    });

    it("keeps an explicit description over the message", () => {
      render(
        <ConfirmDialog
          confirmVariant="danger"
          open
          variant="danger"
          title="Delete"
          description="Spoken summary"
          message="Visible body"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          data-testid="confirm-dialog"
        />
      );
      const id = dialog().getAttribute("aria-describedby");
      expect(document.getElementById(id!)?.textContent).toBe("Spoken summary");
    });
  });

  describe("footer layout (#9863)", () => {
    /** The dialog's action group: every footer button, in one row or one column. */
    const actions = () => document.querySelector(".ui-confirm__actions") as HTMLElement;
    const longPaste = (
      <ConfirmDialog
        confirmVariant="danger"
        open
        title="Paste control characters to 4 terminals?"
        message="M"
        confirmLabel="Paste to 4 terminals"
        secondaryActions={[
          { label: "Paste without control characters", onClick: vi.fn(), testId: "strip" },
          {
            label: "Paste as one line",
            onClick: vi.fn(),
            testId: "one-line",
            disabledReason: "Too long to join into one line.",
          },
        ]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    it("puts an off action's reason on its own row above the buttons", () => {
      render(longPaste);
      const reason = document.querySelector('[data-testid="one-line-reason"]') as HTMLElement;
      const row = reason.closest(".ui-modal__foot-status");
      expect(row).not.toBeNull();
      // The row is the footer's own child, outside the button group.
      expect(row!.parentElement!.classList.contains("ui-modal__foot")).toBe(true);
      expect(actions().contains(reason)).toBe(false);
    });

    it("keeps every footer button in one group, the confirm last", () => {
      render(longPaste);
      const ids = Array.from(actions().querySelectorAll("button")).map((b) =>
        b.getAttribute("data-testid")
      );
      expect(ids).toEqual(["confirm-dialog-cancel", "strip", "one-line", "confirm-dialog-confirm"]);
    });

    it("stacks the buttons together when they do not fit one row, and back when they do", () => {
      const ro = installResizeObserverMock();
      try {
        render(longPaste);
        for (const button of Array.from(actions().querySelectorAll("button"))) {
          Object.defineProperty(button, "offsetWidth", { configurable: true, value: 120 });
        }
        // Four 120 px buttons need 480 px: at 400 px the group stacks as one.
        ro.resize(400);
        expect(actions().hasAttribute("data-stacked")).toBe(true);
        ro.resize(600);
        expect(actions().hasAttribute("data-stacked")).toBe(false);
      } finally {
        ro.restore();
      }
    });
  });
});
