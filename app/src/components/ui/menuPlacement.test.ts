import { describe, expect, it } from "vitest";
import { dropdownBoundary } from "./menuPlacement";

describe("dropdownBoundary (#8098)", () => {
  const dialog = document.createElement("div");
  const body = document.createElement("div");
  dialog.appendChild(body);

  it("leaves the window as the boundary outside a dialog", () => {
    expect(dropdownBoundary(null, null)).toBeUndefined();
    expect(dropdownBoundary(undefined, body)).toBeUndefined();
  });

  it("fits a menu opened from the dialog's body between its head and footer", () => {
    expect(dropdownBoundary(dialog, body)).toBe(body);
  });

  it("fits a menu opened from the head or footer into the whole dialog", () => {
    expect(dropdownBoundary(dialog, null)).toBe(dialog);
  });

  it("ignores a body of another dialog", () => {
    expect(dropdownBoundary(dialog, document.createElement("div"))).toBe(dialog);
  });
});
