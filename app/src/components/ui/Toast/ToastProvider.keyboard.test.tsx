/**
 * Keyboard reach of the toast stack (#8590): its accessible name writes the
 * hotkey as the app writes keys, a toast with a button is followed by the key
 * that reaches it, and Escape inside the stack returns focus.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { drainSonnerRemovalTimers } from "@/test/sonnerTimers";
import { flushAsync } from "@/test/flushAsync";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const announced = vi.hoisted(() => [] as string[]);
vi.mock("@/services/announcer", () => ({
  announce: (text: string) => announced.push(text),
}));

import { ToastProvider } from "./ToastProvider";
import { toast } from "./toast";
import { toastHotkeyLabel, toastRegionLabel } from "./toastHotkey";
import { cycleLandmarkFocus } from "@/services/landmarkFocus";
import { clearOverrides, formatActionBindings, setOverride } from "@/services/keybindings";

let container: HTMLDivElement;
let root: Root;
let outside: HTMLButtonElement;

async function waitFor(predicate: () => boolean, attempts = 60) {
  for (let i = 0; i < attempts; i++) {
    if (predicate()) return;
    await flushAsync();
  }
  throw new Error("waitFor: condition not met within budget");
}

const section = () => document.querySelector("[data-testid='toast-region'] section[aria-live]");
const actionButton = () =>
  document.querySelector<HTMLButtonElement>("[data-sonner-toast] [data-action]");

async function showActionToast() {
  act(() => {
    toast.error("Could not connect to prod-db", {
      action: { label: "Retry", onClick: () => {} },
    });
  });
  await waitFor(() => actionButton() !== null);
}

afterAll(drainSonnerRemovalTimers);

describe("ToastProvider keyboard reach (#8590)", () => {
  beforeEach(() => {
    announced.length = 0;
    outside = document.createElement("button");
    outside.textContent = "outside";
    document.body.appendChild(outside);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<ToastProvider />));
  });

  afterEach(() => {
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
    outside.remove();
  });

  it("names the stack with the formatted hotkey, never sonner's raw chord", async () => {
    await showActionToast();
    const label = section()?.getAttribute("aria-label") ?? "";
    expect(label).toBe(toastRegionLabel());
    expect(label).not.toMatch(/ctrl\+shift\+F8|meta\+alt\+T|metaKey|ctrlKey/);
  });

  it("follows a toast with a button by the hotkey that jumps straight to it (#9025)", async () => {
    await showActionToast();
    expect(announced).toEqual([`Press ${toastHotkeyLabel()} to reach it.`]);
    // Not the "next region" key: from a sidebar it lands in the terminal area.
    const nextRegion = formatActionBindings("focus-next-region-anywhere") ?? "";
    expect(announced[0]).not.toContain(nextRegion);
  });

  it("names the toast hotkey whatever the region keys are bound to (#9025)", async () => {
    setOverride("focus-next-region-anywhere", { key: "F7", ctrl: true });
    try {
      await showActionToast();
      expect(announced).toEqual([`Press ${toastHotkeyLabel()} to reach it.`]);
      expect(announced[0]).not.toMatch(/F6|F7/);
    } finally {
      clearOverrides();
    }
  });

  it("folds a repeated failure into one toast, announced once (#9228)", async () => {
    await showActionToast();
    await showActionToast();
    await showActionToast();
    await waitFor(
      () => document.querySelector("[data-testid='toast-count']")?.textContent === "×3"
    );
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
    expect(document.querySelector("[data-testid='toast-count']")?.getAttribute("aria-hidden")).toBe(
      "true"
    );
    expect(announced).toEqual([`Press ${toastHotkeyLabel()} to reach it.`]);
  });

  it("says nothing extra for a toast without a button", async () => {
    act(() => {
      toast.error("Plain failure");
    });
    await waitFor(() => document.querySelector("[data-sonner-toast]") !== null);
    expect(announced).toEqual([]);
  });

  it("is entered by F6 on the action, and Escape returns focus to where it was", async () => {
    await showActionToast();
    outside.focus();
    expect(cycleLandmarkFocus(1)).toBe("toasts");
    expect(document.activeElement).toBe(actionButton());

    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      document.activeElement?.dispatchEvent(esc);
    });
    expect(esc.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(outside);
  });

  it("leaves Escape alone while focus is outside the stack", async () => {
    await showActionToast();
    outside.focus();
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    outside.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(false);
  });
});
