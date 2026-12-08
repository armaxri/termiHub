import { describe, it, expect, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

/**
 * The docked toast's gap width is switched on by a class on `<html>`, never by
 * a `[style*=…]` match on its inline style (#6984): a style-attribute selector
 * made WebKit re-serialize inline styles on every write, and every bridge
 * screenshot on Linux took ~14s instead of ~0.9s.
 */

const span = vi.hoisted(() => ({
  value: null as null | { left: number; top: number; width: number },
}));

vi.mock("./toastDock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./toastDock")>();
  return { ...actual, computeDockedSpan: () => span.value };
});

import { TOAST_AVOID_ATTR, TOAST_DOCKED_CLASS, useToastAvoidInset } from "./toastAvoid";
import { TOAST_DOCKED_GAP_CLASS, TOAST_DOCKED_WIDTH_VAR } from "./toastDock";

function Probe() {
  useToastAvoidInset(340, 16, 8);
  return null;
}

/** A tall dialog at 1280x800 that leaves no column beside it, so the stack docks. */
function mountDockedDialog() {
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  const dialog = document.createElement("div");
  dialog.setAttribute(TOAST_AVOID_ATTR, "");
  dialog.getBoundingClientRect = () =>
    ({ left: 100, top: 40, right: 1180, bottom: 760, width: 1080, height: 720 }) as DOMRect;
  document.body.appendChild(dialog);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(Probe)));
  return root;
}

describe("docked toast gap width (#6797, #6984)", () => {
  afterEach(() => {
    span.value = null;
    document.body.innerHTML = "";
  });

  it("marks <html> with the gap class while the toast is moved into a gap", () => {
    span.value = { left: 120, top: 8, width: 260 };
    const root = mountDockedDialog();
    const html = document.documentElement;
    expect(html.classList.contains(TOAST_DOCKED_CLASS)).toBe(true);
    expect(html.classList.contains(TOAST_DOCKED_GAP_CLASS)).toBe(true);
    expect(html.style.getPropertyValue(TOAST_DOCKED_WIDTH_VAR)).toBe("260px");
    act(() => root.unmount());
    expect(html.classList.contains(TOAST_DOCKED_GAP_CLASS)).toBe(false);
    expect(html.style.getPropertyValue(TOAST_DOCKED_WIDTH_VAR)).toBe("");
  });

  it("leaves the gap class off while the docked toast sits top-centre", () => {
    const root = mountDockedDialog();
    const html = document.documentElement;
    expect(html.classList.contains(TOAST_DOCKED_CLASS)).toBe(true);
    expect(html.classList.contains(TOAST_DOCKED_GAP_CLASS)).toBe(false);
    act(() => root.unmount());
  });
});
