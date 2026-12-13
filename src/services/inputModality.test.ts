/**
 * Focus rings only for keyboard focus (#7498).
 *
 * The browser's `:focus-visible` heuristic shows a ring on *script* focus when
 * the element focused before had one, and xterm's helper textarea always has
 * one. So clicking an activity-bar item from a terminal, or closing a tab with
 * the mouse, left a full ring on the item that took focus. The tracker records
 * the last input modality on the root element; global.css hides the ring while
 * the last input was a pointer.
 */
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { installInputModality, INPUT_MODALITY_ATTR } from "./inputModality";

const modality = () => document.documentElement.getAttribute(INPUT_MODALITY_ATTR);

describe("input modality tracker (#7498)", () => {
  let teardown: (() => void) | null = null;

  afterEach(() => {
    teardown?.();
    teardown = null;
  });

  it("marks the root as pointer after a pointer press", () => {
    teardown = installInputModality();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(modality()).toBe("pointer");
  });

  it("marks the root as keyboard after a key press", () => {
    teardown = installInputModality();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(modality()).toBe("keyboard");
  });

  it("sees a key press even when the target stops its propagation (xterm does)", () => {
    teardown = installInputModality();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    const field = document.createElement("textarea");
    document.body.appendChild(field);
    field.addEventListener("keydown", (e) => e.stopPropagation());
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(modality()).toBe("keyboard");
    field.remove();
  });

  it("ignores a lone modifier key, so Cmd+click stays a pointer action", () => {
    teardown = installInputModality();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta", bubbles: true }));
    expect(modality()).toBe("pointer");
  });

  it("removes the mark and its listeners on teardown", () => {
    teardown = installInputModality();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    teardown();
    teardown = null;
    expect(modality()).toBeNull();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(modality()).toBeNull();
  });
});

describe("global.css hides the ring after a pointer action (#7498)", () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "styles", "global.css"),
    "utf8"
  );
  const rule = css.match(/:root\[data-input-modality="pointer"\][^{]*\{[^}]*\}/);

  it("has a pointer-modality rule on :focus-visible", () => {
    expect(rule).not.toBeNull();
    expect(rule![0]).toContain(":focus-visible");
    expect(rule![0]).toMatch(/outline:\s*none/);
  });

  it("keeps the ring on text fields, where focus is where you type", () => {
    expect(rule![0]).toMatch(/:not\([^)]*input[^)]*textarea[^)]*\)/);
  });
});
