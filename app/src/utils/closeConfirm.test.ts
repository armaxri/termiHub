/**
 * The single "ask before closing a live session" choice (#5844): which closes
 * each choice asks for, how "Don't ask again" narrows it, and the fallback for
 * an unset or unknown value.
 */
import { describe, it, expect } from "vitest";
import {
  CLOSE_LIVE_SESSION_CONFIRM_CHOICES,
  closeConfirmAsks,
  closeConfirmWithout,
  resolveCloseConfirm,
  settingsAskBeforeClose,
  type CloseLiveSessionConfirm,
} from "./closeConfirm";

describe("closeConfirm", () => {
  it.each([
    ["always", true, true],
    ["shortcut", false, true],
    ["pointer", true, false],
    ["never", false, false],
  ] as const)("%s asks for pointer=%s, shortcut=%s", (choice, pointer, shortcut) => {
    expect(closeConfirmAsks(choice, "pointer")).toBe(pointer);
    expect(closeConfirmAsks(choice, "shortcut")).toBe(shortcut);
  });

  it("defaults to 'only when a program is running' when unset or unknown (#6751)", () => {
    expect(resolveCloseConfirm({})).toBe("running");
    expect(resolveCloseConfirm({ closeLiveSessionConfirm: "bogus" as unknown as "never" })).toBe(
      "running"
    );
    // A caller that cannot tell what runs gets the safe answer: ask.
    expect(settingsAskBeforeClose({}, "shortcut")).toBe(true);
    expect(settingsAskBeforeClose({}, "pointer")).toBe(true);
  });

  it.each([
    ["running", true],
    ["unknown", true],
    ["idle", false],
  ] as const)("'running' asks for a %s session: %s, for both triggers", (activity, asks) => {
    expect(closeConfirmAsks("running", "pointer", activity)).toBe(asks);
    expect(closeConfirmAsks("running", "shortcut", activity)).toBe(asks);
  });

  it("the other choices ignore what the session is doing", () => {
    expect(closeConfirmAsks("always", "pointer", "idle")).toBe(true);
    expect(closeConfirmAsks("never", "pointer", "running")).toBe(false);
    expect(closeConfirmAsks("shortcut", "shortcut", "idle")).toBe(true);
  });

  it.each([
    ["always", "shortcut", "pointer"],
    ["always", "pointer", "shortcut"],
    ["shortcut", "shortcut", "never"],
    ["pointer", "pointer", "never"],
    ["shortcut", "pointer", "shortcut"],
    ["never", "pointer", "never"],
    ["running", "pointer", "never"],
    ["running", "shortcut", "never"],
  ] as const)("Don't ask again on %s from a %s close gives %s", (choice, trigger, next) => {
    expect(closeConfirmWithout(choice, trigger)).toBe(next);
  });

  it("'Don't ask again' never re-enables a confirm and always silences its own trigger", () => {
    for (const choice of CLOSE_LIVE_SESSION_CONFIRM_CHOICES) {
      for (const trigger of ["pointer", "shortcut"] as const) {
        const next: CloseLiveSessionConfirm = closeConfirmWithout(choice, trigger);
        expect(closeConfirmAsks(next, trigger, "running")).toBe(false);
        // "running" does not tell the triggers apart, so its opt-out is total.
        if (choice === "running") continue;
        const other = trigger === "pointer" ? "shortcut" : "pointer";
        expect(closeConfirmAsks(next, other)).toBe(closeConfirmAsks(choice, other));
      }
    }
  });
});
