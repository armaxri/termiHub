import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { offReasonOf } from "@/test/offReason";
import { UnlockDialog } from "./UnlockDialog";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    isBiometricUnlockError: actual.isBiometricUnlockError,
    isWrongMasterPasswordError: actual.isWrongMasterPasswordError,
    unlockCredentialStore: vi.fn(),
    resetCredentialStore: vi.fn(),
    getOsAuthInfo: vi.fn(),
    unlockCredentialStoreBiometric: vi.fn(),
  };
});

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

import { toast } from "@/components/ui";
import { recordToastCalls } from "@/test/inlineStatusProbe";
import {
  unlockCredentialStore,
  resetCredentialStore,
  getOsAuthInfo,
  unlockCredentialStoreBiometric,
} from "@/services/api";
import {
  OS_AUTH_AVAILABLE,
  OS_AUTH_BIOMETRIC_ENABLED,
  OS_AUTH_UNAVAILABLE,
} from "@/test/osAuthFixtures";

const mockedOsAuth = vi.mocked(getOsAuthInfo);
const mockedBiometric = vi.mocked(unlockCredentialStoreBiometric);

const mockedUnlock = vi.mocked(unlockCredentialStore);
const mockedReset = vi.mocked(resetCredentialStore);

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

describe("UnlockDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    mockedOsAuth.mockResolvedValue(OS_AUTH_UNAVAILABLE);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("renders the description and the password field as separate blocks in one stack (#4710)", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    const body = query("unlock-dialog-body");
    expect(body).not.toBeNull();
    expect(body!.classList.contains("unlock-dialog__body")).toBe(true);
    const description = query("unlock-dialog-description");
    const field = query("unlock-dialog-field");
    // Both are direct children of the spacing container, so the stack gap
    // separates them and the input never sits on the description text.
    expect(description!.parentElement).toBe(body);
    expect(field!.parentElement).toBe(body);
    expect(description!.contains(query("unlock-dialog-input"))).toBe(false);
    expect(field!.contains(query("unlock-dialog-input"))).toBe(true);
    expect(field!.classList.contains("ui-field")).toBe(true);
    // The field carries a real label tied to the input.
    const input = query("unlock-dialog-input") as HTMLInputElement;
    expect(field!.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("Master password");
    // The reset link is no longer in the body stack (#5188): it sits in the footer.
    expect(body!.contains(query("unlock-dialog-forgot"))).toBe(false);
  });

  it("keeps the error message as its own block in the stack (#4710)", async () => {
    mockedUnlock.mockRejectedValue(new Error("wrong"));
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    const input = query("unlock-dialog-input") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "bad");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      query("unlock-dialog-unlock")!.click();
    });
    // The failure is the password field's own error line (with the failure
    // glyph, #8616), stacked under the input inside the field, which is one
    // block of the body stack.
    const field = query("unlock-dialog-field");
    expect(query("unlock-dialog-error")!.parentElement).toBe(field);
    expect(field!.parentElement).toBe(query("unlock-dialog-body"));
    expect(query("unlock-dialog-error")!.querySelector("svg")).not.toBeNull();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain("unlock-dialog-password-error");
  });

  it("renders correctly when open", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    expect(query("unlock-dialog-input")).not.toBeNull();
    expect(query("unlock-dialog-cancel")).not.toBeNull();
    expect(query("unlock-dialog-unlock")).not.toBeNull();
    // No connect is waiting, so no fall-through is offered.
    expect(query("unlock-dialog-connect-without-saved")).toBeNull();
  });

  it("does not render content when closed", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={false} onOpenChange={vi.fn()} />);
    });

    expect(query("unlock-dialog-input")).toBeNull();
  });

  it("calls unlockCredentialStore on submit and closes on success", async () => {
    mockedUnlock.mockResolvedValueOnce(undefined);
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    const input = query("unlock-dialog-input") as HTMLInputElement;
    act(() => {
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!;
      nativeInputValueSetter.call(input, "my-password");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const unlockBtn = query("unlock-dialog-unlock") as HTMLButtonElement;
    await act(async () => {
      unlockBtn.click();
    });

    expect(mockedUnlock).toHaveBeenCalledWith("my-password");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows error on failed unlock and clears password", async () => {
    // The backend's typed wrong-password flag (#9017), not its text, picks the wording.
    mockedUnlock.mockRejectedValueOnce({
      message: "anything",
      corrupted: false,
      unreadable: false,
      wrongMasterPassword: true,
    });
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    const input = query("unlock-dialog-input") as HTMLInputElement;
    act(() => {
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!;
      nativeInputValueSetter.call(input, "wrong-password");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const unlockBtn = query("unlock-dialog-unlock") as HTMLButtonElement;
    await act(async () => {
      unlockBtn.click();
    });

    expect(query("unlock-dialog-error")).not.toBeNull();
    expect(query("unlock-dialog-error")!.textContent).toBe("Incorrect master password.");
    expect(onOpenChange).not.toHaveBeenCalled();

    // Password should be cleared
    const updatedInput = query("unlock-dialog-input") as HTMLInputElement;
    expect(updatedInput.value).toBe("");
  });

  it("shows any other unlock failure as its own reason, never as a wrong password (#9017)", async () => {
    mockedUnlock.mockRejectedValueOnce({
      message: "Auto-lock is unavailable, so saved passwords cannot be unlocked safely.",
      corrupted: false,
      unreadable: false,
      wrongMasterPassword: false,
    });
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    await submitPassword("my-password");

    const error = query("unlock-dialog-error")?.textContent ?? "";
    expect(error).toContain("Auto-lock is unavailable");
    expect(error).not.toContain("Incorrect master password");
  });

  it("cancel calls onOpenChange(false)", async () => {
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    act(() => {
      (query("unlock-dialog-cancel") as HTMLButtonElement).click();
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  // --- #5188: a waiting connect can go on without the vault ---

  it("offers 'Type password instead' beside a Cancel when a connect waits", async () => {
    const onOpenChange = vi.fn();
    const onConnectWithoutSaved = vi.fn();
    await act(async () => {
      root.render(
        <UnlockDialog
          open={true}
          onOpenChange={onOpenChange}
          connectFallback={true}
          onConnectWithoutSaved={onConnectWithoutSaved}
        />
      );
    });

    const btn = query("unlock-dialog-connect-without-saved") as HTMLButtonElement;
    expect(btn.textContent).toBe("Type password instead");
    expect(btn.className).toContain("ui-btn--secondary");
    expect(document.body.textContent).not.toMatch(/\bSkip\b/);
    // #5838: Cancel stays, first button in the row (after the #9319 reason
    // line); Unlock is the one primary.
    const cancel = query("unlock-dialog-cancel") as HTMLButtonElement;
    expect(cancel).not.toBeNull();
    const actions = cancel.parentElement!;
    expect(actions.querySelector("button")).toBe(cancel);
    expect(actions.querySelectorAll(".ui-btn--primary").length).toBe(1);
    act(() => btn.click());

    expect(onConnectWithoutSaved).toHaveBeenCalledTimes(1);
    // Falling through is not a cancel: the dialog leaves the closing to the store.
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(mockedUnlock).not.toHaveBeenCalled();
  });

  it("Escape closes through onOpenChange(false) (the cancel path)", async () => {
    const onOpenChange = vi.fn();
    const onConnectWithoutSaved = vi.fn();
    await act(async () => {
      root.render(
        <UnlockDialog
          open={true}
          onOpenChange={onOpenChange}
          connectFallback={true}
          onConnectWithoutSaved={onConnectWithoutSaved}
        />
      );
    });

    act(() => {
      query("unlock-dialog-input")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConnectWithoutSaved).not.toHaveBeenCalled();
  });

  it("places the reset link under the actions, not under the error line", async () => {
    mockedUnlock.mockRejectedValueOnce(new Error("wrong"));
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    const input = query("unlock-dialog-input") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "bad");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      query("unlock-dialog-unlock")!.click();
    });

    const error = query("unlock-dialog-error")!;
    const forgot = query("unlock-dialog-forgot")!;
    const unlock = query("unlock-dialog-unlock")!;
    const footer = query("unlock-dialog-footer")!;
    // The link is in the footer, not the body that holds the error line…
    expect(footer.contains(forgot)).toBe(true);
    expect(query("unlock-dialog-body")!.contains(forgot)).toBe(false);
    expect(error.nextElementSibling).toBeNull();
    // …and it comes after the action buttons in document order.
    expect(unlock.compareDocumentPosition(forgot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(error.compareDocumentPosition(forgot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // It stays tertiary.
    expect(forgot.closest(".unlock-dialog__forgot-row")).not.toBeNull();
  });

  it("unlock button is off with a reason line while the password is empty (#9319)", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    const unlockBtn = query("unlock-dialog-unlock") as HTMLButtonElement;
    // Off with a reason (#9023): still focusable, and it says why in the footer.
    expect(unlockBtn.disabled).toBe(false);
    expect(offReasonOf(unlockBtn)).toBe("Enter your master password to unlock.");
    const reason = query("unlock-dialog-unlock-reason")!;
    expect(reason.closest(".ui-modal__foot-note")).not.toBeNull();
    expect(reason.closest('[data-testid="unlock-dialog-footer"]')).not.toBeNull();

    const input = query("unlock-dialog-input") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "pw");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(offReasonOf(unlockBtn)).toBeNull();
    expect(unlockBtn.hasAttribute("aria-describedby")).toBe(false);
    expect(query("unlock-dialog-unlock-reason")).toBeNull();
  });

  // --- (#1144): corrupt store surfaces a reset affordance, not a wrong-pw loop ---

  async function submitPassword(value: string) {
    const input = query("unlock-dialog-input") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const unlockBtn = query("unlock-dialog-unlock") as HTMLButtonElement;
    await act(async () => {
      unlockBtn.click();
    });
  }

  /** Accept the shared "Start over" confirm the reset opens. */
  async function confirmReset() {
    await act(async () => {
      (query("confirm-dialog-confirm") as HTMLButtonElement).click();
    });
  }

  it("asks the forgot-password confirm before resetting a corrupt store", async () => {
    mockedUnlock.mockRejectedValueOnce({ message: "corrupt", corrupted: true });
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    await submitPassword("anything");
    await act(async () => {
      (query("unlock-dialog-reset") as HTMLButtonElement).click();
    });
    // The same confirm as "Forgot master password?": one implementation.
    const confirmText = query("unlock-dialog-reset-confirm")?.textContent ?? "";
    expect(confirmText).toContain("removes all saved passwords");
    expect(query("confirm-dialog-confirm")?.textContent).toBe("Remove all saved passwords");
    expect(mockedReset).not.toHaveBeenCalled();
    // Keep saved passwords backs out without a reset.
    await act(async () => {
      (query("confirm-dialog-cancel") as HTMLButtonElement).click();
    });
    expect(query("unlock-dialog-reset-confirm")).toBeNull();
    expect(mockedReset).not.toHaveBeenCalled();
    expect(query("unlock-dialog-reset")).not.toBeNull();
  });

  it("shows the reset affordance (not wrong-password) when the store is corrupt", async () => {
    mockedUnlock.mockRejectedValueOnce({ message: "corrupt", corrupted: true });
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    await submitPassword("anything");

    expect(query("unlock-dialog-reset")).not.toBeNull();
    // Must NOT tell the user their password is wrong in the corruption case.
    expect(query("unlock-dialog-error")?.textContent ?? "").not.toContain(
      "Incorrect master password"
    );
  });

  it("does NOT show the reset affordance on an ordinary wrong password", async () => {
    mockedUnlock.mockRejectedValueOnce({ message: "wrong", corrupted: false });
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    await submitPassword("wrong-password");

    expect(query("unlock-dialog-reset")).toBeNull();
    expect(query("unlock-dialog-error")).not.toBeNull();
  });

  it("reset affordance calls resetCredentialStore and closes the dialog", async () => {
    mockedUnlock.mockRejectedValueOnce({ message: "corrupt", corrupted: true });
    mockedReset.mockResolvedValueOnce({ backupPath: null });
    const onOpenChange = vi.fn();
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    await submitPassword("anything");

    const resetBtn = query("unlock-dialog-reset") as HTMLButtonElement;
    await act(async () => {
      resetBtn.click();
    });
    await confirmReset();

    expect(mockedReset).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows the reset message as a toast after the dialog closed (#6718)", async () => {
    mockedUnlock.mockRejectedValueOnce({ message: "corrupt", corrupted: true });
    mockedReset.mockResolvedValueOnce({ backupPath: null });
    const calls = recordToastCalls(vi.spyOn(toast, "success"));
    // A parent that really closes the dialog.
    const onOpenChange = (open: boolean) =>
      root.render(<UnlockDialog open={open} onOpenChange={onOpenChange} />);
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    await submitPassword("anything");
    await act(async () => {
      (query("unlock-dialog-reset") as HTMLButtonElement).click();
    });
    await confirmReset();

    expect(query("unlock-dialog-input")).toBeNull();
    expect(calls).toEqual([
      {
        message: "Saved passwords removed. Set a new master password to start over.",
        inline: false,
      },
    ]);
  });

  // --- #7669: a read error offers a retry; a reset keeps a backup ---

  it("offers a retry, not a reset, when the store file cannot be read", async () => {
    mockedUnlock.mockRejectedValueOnce({
      message: "Could not read saved passwords: Permission denied (os error 13)",
      corrupted: false,
      unreadable: true,
    });
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    await submitPassword("my-password");

    // No destructive affordance for a file that is merely unreadable.
    expect(query("unlock-dialog-reset")).toBeNull();
    const error = query("unlock-dialog-error")?.textContent ?? "";
    expect(error).toContain("Could not read saved passwords");
    expect(error).toContain("Permission denied");
    expect(error).toContain("Try again");
    expect(error).not.toContain("Incorrect master password");
    expect(error).not.toMatch(/corrupt/i);
    // The retry is one click: the password stays and the button says so.
    expect((query("unlock-dialog-input") as HTMLInputElement).value).toBe("my-password");
    const retry = query("unlock-dialog-unlock") as HTMLButtonElement;
    expect(retry.textContent).toBe("Try again");
    expect(retry.disabled).toBe(false);
  });

  it("retrying after a read error unlocks with the same password", async () => {
    mockedUnlock
      .mockRejectedValueOnce({ message: "busy", corrupted: false, unreadable: true })
      .mockResolvedValueOnce(undefined);
    const onOpenChange = vi.fn();
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    await submitPassword("my-password");
    await act(async () => {
      (query("unlock-dialog-unlock") as HTMLButtonElement).click();
    });

    expect(mockedUnlock).toHaveBeenCalledTimes(2);
    expect(mockedUnlock).toHaveBeenLastCalledWith("my-password");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("names the kept backup file after a reset", async () => {
    mockedUnlock.mockRejectedValueOnce({ message: "corrupt", corrupted: true });
    mockedReset.mockResolvedValueOnce({
      backupPath: "/cfg/credentials.enc.reset-20261215T101500Z",
    });
    const calls = recordToastCalls(vi.spyOn(toast, "success"));
    const onOpenChange = (open: boolean) =>
      root.render(<UnlockDialog open={open} onOpenChange={onOpenChange} />);
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    await submitPassword("anything");
    await act(async () => {
      (query("unlock-dialog-reset") as HTMLButtonElement).click();
    });
    await confirmReset();

    expect(calls).toHaveLength(1);
    expect(calls[0].message).toContain("/cfg/credentials.enc.reset-20261215T101500Z");
  });

  it("says the corrupt-store reset keeps a backup of the old file", async () => {
    mockedUnlock.mockRejectedValueOnce({ message: "corrupt", corrupted: true });
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    await submitPassword("anything");

    const error = query("unlock-dialog-error")?.textContent ?? "";
    expect(error).toMatch(/backup/i);
    expect(error).not.toMatch(/will be lost/i);
  });

  // --- #5838: a plain field and a short reset link ---

  it("labels the field once, with no placeholder repeating the label", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    const input = query("unlock-dialog-input") as HTMLInputElement;
    expect(input.getAttribute("placeholder")).toBeNull();
    expect(query("unlock-dialog-field")?.textContent).toContain("Master password");
    expect(query("unlock-dialog-forgot")?.textContent).toBe("Forgot master password?");
  });

  // --- #6719: the disabled Unlock stays the primary; the reset reads as a link ---

  it("keeps the empty-field Unlock a disabled primary, unlike the secondary Cancel", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    const unlock = query("unlock-dialog-unlock") as HTMLButtonElement;
    const cancel = query("unlock-dialog-cancel") as HTMLButtonElement;
    expect(unlock.getAttribute("aria-disabled")).toBe("true");
    expect(unlock.classList.contains("ui-btn--primary")).toBe(true);
    expect(cancel.classList.contains("ui-btn--secondary")).toBe(true);
  });

  it("renders 'Forgot master password?' as a link-styled button", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    const forgot = query("unlock-dialog-forgot") as HTMLButtonElement;
    expect(forgot.tagName).toBe("BUTTON");
    expect(forgot.type).toBe("button");
    expect(forgot.classList.contains("ui-btn--link")).toBe(true);
    expect(forgot.classList.contains("ui-btn--ghost")).toBe(false);
  });

  it("Cancel closes the dialog while a connect waits, without the fallback", async () => {
    const onOpenChange = vi.fn();
    const onConnectWithoutSaved = vi.fn();
    await act(async () => {
      root.render(
        <UnlockDialog
          open={true}
          onOpenChange={onOpenChange}
          connectFallback={true}
          onConnectWithoutSaved={onConnectWithoutSaved}
        />
      );
    });
    act(() => (query("unlock-dialog-cancel") as HTMLButtonElement).click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConnectWithoutSaved).not.toHaveBeenCalled();
  });

  // --- #1360: forgot-password recovery path (always available, guarded) ---

  it("always offers a forgot-password reset affordance, even without corruption", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    // No failed unlock, no corruption — the recovery affordance is still present.
    expect(query("unlock-dialog-forgot")).not.toBeNull();
  });

  it("does not reset immediately — it opens a destructive confirm first", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    const forgot = query("unlock-dialog-forgot") as HTMLButtonElement;
    await act(async () => {
      forgot.click();
    });

    // A confirm dialog appears warning that every saved password goes.
    expect(query("unlock-dialog-reset-confirm")).not.toBeNull();
    // #5838: the confirm says it removes every saved password, on its button too.
    const confirmText = query("unlock-dialog-reset-confirm")!.textContent ?? "";
    expect(confirmText).toContain("removes all saved passwords");
    // #7669: it names the backup it keeps instead of claiming a permanent delete.
    expect(confirmText).toContain("credentials.enc.reset-");
    expect(confirmText).not.toMatch(/permanently|cannot be undone/i);
    expect(query("confirm-dialog-confirm")?.textContent).toBe("Remove all saved passwords");
    // The store is NOT reset until the user confirms.
    expect(mockedReset).not.toHaveBeenCalled();
  });

  it("resets the store only after the forgot-password confirm is accepted", async () => {
    mockedReset.mockResolvedValueOnce({ backupPath: null });
    const onOpenChange = vi.fn();
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    const forgot = query("unlock-dialog-forgot") as HTMLButtonElement;
    await act(async () => {
      forgot.click();
    });

    const confirmBtn = query("confirm-dialog-confirm") as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });

    expect(mockedReset).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("offers the new master-password setup on the reset toast (#9017)", async () => {
    mockedReset.mockResolvedValueOnce({ backupPath: null });
    const success = vi.spyOn(toast, "success");
    const onOpenChange = (open: boolean) =>
      root.render(<UnlockDialog open={open} onOpenChange={onOpenChange} />);
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
    });

    await act(async () => {
      (query("unlock-dialog-forgot") as HTMLButtonElement).click();
    });
    await act(async () => {
      (query("confirm-dialog-confirm") as HTMLButtonElement).click();
    });

    expect(success).toHaveBeenCalledTimes(1);
    const options = success.mock.calls[0][1];
    expect(options?.action?.label).toBe("Set master password");
    expect(options?.action?.testId).toBe("unlock-dialog-reset-set-up");
  });

  it("lets a waiting connect go on with a typed password after a reset (#9017)", async () => {
    mockedReset.mockResolvedValueOnce({ backupPath: null });
    const onOpenChange = vi.fn();
    const onConnectWithoutSaved = vi.fn();
    await act(async () => {
      root.render(
        <UnlockDialog
          open={true}
          onOpenChange={onOpenChange}
          connectFallback
          onConnectWithoutSaved={onConnectWithoutSaved}
        />
      );
    });

    await act(async () => {
      (query("unlock-dialog-forgot") as HTMLButtonElement).click();
    });
    await act(async () => {
      (query("confirm-dialog-confirm") as HTMLButtonElement).click();
    });

    expect(mockedReset).toHaveBeenCalledTimes(1);
    // The connect is not canceled: it falls back to "Type password instead".
    expect(onConnectWithoutSaved).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("says in the forgot confirm that the old passwords can be restored later (#9017)", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });
    await act(async () => {
      (query("unlock-dialog-forgot") as HTMLButtonElement).click();
    });
    const text = query("unlock-dialog-reset-confirm")!.textContent ?? "";
    expect(text).toContain("Settings ▸ Passwords");
    expect(text).toContain("Passwords you save in the meantime are kept");
  });

  it("does not reset when the forgot-password confirm is cancelled", async () => {
    await act(async () => {
      root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
    });

    const forgot = query("unlock-dialog-forgot") as HTMLButtonElement;
    await act(async () => {
      forgot.click();
    });

    const cancelBtn = query("confirm-dialog-cancel") as HTMLButtonElement;
    await act(async () => {
      cancelBtn.click();
    });

    expect(mockedReset).not.toHaveBeenCalled();
    expect(query("unlock-dialog-reset-confirm")).toBeNull();
  });

  describe("biometric unlock", () => {
    async function renderOpen(onOpenChange = vi.fn()) {
      await act(async () => {
        root.render(<UnlockDialog open={true} onOpenChange={onOpenChange} />);
      });
      await act(async () => {});
      return onOpenChange;
    }

    it("does not offer biometrics when not turned on", async () => {
      mockedOsAuth.mockResolvedValue(OS_AUTH_AVAILABLE);
      await renderOpen();
      expect(query("unlock-dialog-biometric")).toBeNull();
      expect(mockedBiometric).not.toHaveBeenCalled();
    });

    it("prompts for biometrics first and closes on success", async () => {
      mockedOsAuth.mockResolvedValue(OS_AUTH_BIOMETRIC_ENABLED);
      mockedBiometric.mockResolvedValue(undefined);
      const onOpenChange = await renderOpen();
      expect(mockedBiometric).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("falls back to the master password quietly when the prompt is cancelled", async () => {
      mockedOsAuth.mockResolvedValue(OS_AUTH_BIOMETRIC_ENABLED);
      mockedBiometric.mockRejectedValue({ kind: "cancelled", message: "cancelled" });
      const onOpenChange = await renderOpen();
      expect(mockedBiometric).toHaveBeenCalledTimes(1);
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(query("unlock-dialog-error")).toBeNull();
      expect(query("unlock-dialog-input")).not.toBeNull();
      // Retry is offered, and prompts again.
      expect(query("unlock-dialog-biometric")?.textContent).toContain("Touch ID");
      await act(async () => {
        (query("unlock-dialog-biometric") as HTMLButtonElement).click();
      });
      expect(mockedBiometric).toHaveBeenCalledTimes(2);
    });

    /**
     * Open the dialog with the OS prompt still running, drop focus out of the
     * dialog the way a disabled biometric button does (#8649), then settle the
     * prompt with `rejection`.
     */
    async function rejectPromptWithFocusLost(rejection: { kind: string; message: string }) {
      mockedOsAuth.mockResolvedValue(OS_AUTH_BIOMETRIC_ENABLED);
      let reject: (err: unknown) => void = () => {};
      mockedBiometric.mockReturnValue(
        new Promise<void>((_resolve, rej) => {
          reject = rej;
        })
      );
      await renderOpen();
      expect(mockedBiometric).toHaveBeenCalledTimes(1);
      (document.activeElement as HTMLElement | null)?.blur();
      expect(document.activeElement).toBe(document.body);
      await act(async () => {
        reject(rejection);
      });
    }

    it("focuses the master-password field after a cancelled prompt (#8649)", async () => {
      await rejectPromptWithFocusLost({ kind: "cancelled", message: "cancelled" });
      expect(document.activeElement).toBe(query("unlock-dialog-input"));
      expect(query("unlock-dialog-error")).toBeNull();
    });

    it("focuses the master-password field after a failed attempt and keeps the error announced (#8649)", async () => {
      await rejectPromptWithFocusLost({
        kind: "authFailed",
        message: "Touch ID did not recognise you. Enter your master password.",
      });
      const input = query("unlock-dialog-input") as HTMLInputElement;
      expect(document.activeElement).toBe(input);
      const error = query("unlock-dialog-error")!;
      expect(error.textContent).toMatch(/did not recognise/);
      expect(error.getAttribute("role")).toBe("alert");
      expect(input.getAttribute("aria-describedby") ?? "").toContain(error.id);
    });

    it("explains an invalidated enrollment and keeps the password path", async () => {
      mockedOsAuth.mockResolvedValue(OS_AUTH_BIOMETRIC_ENABLED);
      mockedBiometric.mockRejectedValue({
        kind: "invalidated",
        message:
          "Your fingerprints or face data have changed. Biometric unlock has been turned off.",
      });
      await renderOpen();
      expect(query("unlock-dialog-error")?.textContent).toMatch(/turned off/);
      expect(query("unlock-dialog-input")).not.toBeNull();
      // The capability is re-read so the stale button disappears.
      expect(mockedOsAuth.mock.calls.length).toBeGreaterThan(1);
    });
  });

  // #5629: a wrong password is an error on the field, never a recoloured button.
  describe("wrong-password error state (#5629)", () => {
    async function submitWrongPassword() {
      mockedUnlock.mockRejectedValue(new Error("wrong"));
      await act(async () => {
        root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
      });
      const input = query("unlock-dialog-input") as HTMLInputElement;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(input, "bad");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        query("unlock-dialog-unlock")!.click();
      });
      // Let any button lifecycle settle (a resolved async click flashes success).
      await act(async () => {
        await Promise.resolve();
      });
    }

    it("keeps Unlock the filled primary button, without the success flash", async () => {
      await submitWrongPassword();
      const unlock = query("unlock-dialog-unlock")!;
      expect(unlock.classList.contains("ui-btn--primary")).toBe(true);
      expect(unlock.classList.contains("ui-btn--success")).toBe(false);
      expect(unlock.classList.contains("ui-btn--pending")).toBe(false);
    });

    it("marks the password field invalid and links it to the message", async () => {
      await submitWrongPassword();
      const input = query("unlock-dialog-input") as HTMLInputElement;
      const error = query("unlock-dialog-error")!;
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(input.classList.contains("ui-input--error")).toBe(true);
      expect(error.id).not.toBe("");
      expect(input.getAttribute("aria-describedby") ?? "").toContain(error.id);
    });

    it("has no error state before an attempt", async () => {
      await act(async () => {
        root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
      });
      const input = query("unlock-dialog-input") as HTMLInputElement;
      expect(input.getAttribute("aria-invalid")).toBeNull();
      expect(input.classList.contains("ui-input--error")).toBe(false);
    });
  });

  describe("names the waiting connection (#5684)", () => {
    it("the plain (status-bar) unlock keeps the generic text", async () => {
      await act(async () => {
        root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} />);
      });
      expect(query("unlock-dialog-waiting")).toBeNull();
      expect(query("unlock-dialog-description")?.textContent).toBe(
        "termiHub has saved passwords that are encrypted with your master password."
      );
    });

    it("says an idle lock is why it is back (#10128)", async () => {
      await act(async () => {
        root.render(
          <UnlockDialog open={true} onOpenChange={vi.fn()} lockReason="idle" autoLockMinutes={15} />
        );
      });
      const reason = query("unlock-dialog-lock-reason");
      expect(reason?.textContent).toBe("Saved passwords locked after 15 minutes without use.");
      // It leads the body, before the generic description.
      expect(reason?.parentElement).toBe(query("unlock-dialog-body"));
      expect(reason?.nextElementSibling).toBe(query("unlock-dialog-description"));
    });

    it.each([
      ["a first unlock", null],
      ["a Lock now", "manual" as const],
    ])("gives no lock reason for %s (#10128)", async (_label, lockReason) => {
      await act(async () => {
        root.render(
          <UnlockDialog
            open={true}
            onOpenChange={vi.fn()}
            lockReason={lockReason}
            autoLockMinutes={15}
          />
        );
      });
      expect(query("unlock-dialog-lock-reason")).toBeNull();
    });

    it("a waiting connect is named with its type and secret kind", async () => {
      await act(async () => {
        root.render(
          <UnlockDialog
            open={true}
            onOpenChange={vi.fn()}
            connectFallback
            onConnectWithoutSaved={vi.fn()}
            waiting={[{ name: "prod-db", transport: "SSH", secret: "password" }]}
          />
        );
      });
      const line = query("unlock-dialog-waiting");
      expect(line?.textContent).toBe("Unlock to connect to prod-db (SSH) with its saved password.");
      // It sits in the body stack, after the generic description.
      expect(line?.parentElement).toBe(query("unlock-dialog-body"));
      expect(query("unlock-dialog-description")?.nextElementSibling).toBe(line);
    });

    it("a key passphrase reads 'passphrase'; an unknown type drops the parenthesis", async () => {
      await act(async () => {
        root.render(
          <UnlockDialog
            open={true}
            onOpenChange={vi.fn()}
            waiting={[{ name: "build-1", secret: "passphrase" }]}
          />
        );
      });
      expect(query("unlock-dialog-waiting")?.textContent).toBe(
        "Unlock to connect to build-1 with its saved passphrase."
      );
    });

    it.each([
      [1, "and 1 more connection with their saved credentials."],
      [3, "and 3 more connections with their saved credentials."],
    ])("several waiting connects name the first and count %i more", async (more, tail) => {
      const others = Array.from({ length: more }, (_, i) => ({
        name: `other-${i}`,
        transport: "Telnet",
        secret: "password" as const,
      }));
      await act(async () => {
        root.render(
          <UnlockDialog
            open={true}
            onOpenChange={vi.fn()}
            waiting={[{ name: "prod-db", transport: "SSH", secret: "password" }, ...others]}
          />
        );
      });
      expect(query("unlock-dialog-waiting")?.textContent).toBe(
        `Unlock to connect to prod-db (SSH) ${tail}`
      );
    });
  });

  describe("names a waiting service or background task (#9318)", () => {
    it.each([
      [
        { name: "share", secret: "password" as const, service: "fileServer" as const },
        "Unlock to start the file server “share” with its saved password.",
      ],
      [
        { name: "db-tunnel", secret: "passphrase" as const, service: "tunnel" as const },
        "Unlock to start the SSH tunnel “db-tunnel” with its saved passphrase.",
      ],
      [{ name: "", secret: "password" as const }, "A background task needs a saved password."],
      [{ name: "", secret: "passphrase" as const }, "A background task needs a saved passphrase."],
    ])("%o", async (waiter, text) => {
      await act(async () => {
        root.render(<UnlockDialog open={true} onOpenChange={vi.fn()} waiting={[waiter]} />);
      });
      expect(query("unlock-dialog-waiting")?.textContent).toBe(text);
    });

    it("a service waiting with a connect names the first and counts the rest", async () => {
      await act(async () => {
        root.render(
          <UnlockDialog
            open={true}
            onOpenChange={vi.fn()}
            waiting={[
              { name: "share", secret: "password", service: "fileServer" },
              { name: "prod-db", transport: "SSH", secret: "password" },
            ]}
          />
        );
      });
      expect(query("unlock-dialog-waiting")?.textContent).toBe(
        "Unlock for the file server “share” and 1 more waiting on saved credentials."
      );
    });
  });
});
