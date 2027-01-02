/**
 * The size and date of both copies in the upload conflict prompt (#6621), so
 * the user can tell which copy is newer before choosing.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { FileConflictDetails } from "./FileConflictDetails";
import type { FileConflictDetails as Details } from "@/hooks/useFileMoveTransfer";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(existing: Details | null, incoming: Details | null) {
  act(() => root.render(<FileConflictDetails existing={existing} incoming={incoming} />));
}

const text = (testId: string) =>
  container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null;
const has = (testId: string) => container.querySelector(`[data-testid="${testId}"]`) !== null;

const OLD = { size: 1834, modified: "2026-10-01T12:00:00Z" };
const NEW = { size: 2048, modified: "2026-11-15T09:30:00Z" };

describe("FileConflictDetails (#6621)", () => {
  it("shows the size and modified date of both copies", () => {
    render(OLD, NEW);
    expect(text("file-conflict-existing")).toContain("1.8 KB");
    expect(text("file-conflict-incoming")).toContain("2.0 KB");
    expect(text("file-conflict-existing")).toContain("2026");
    expect(container.querySelectorAll("dt")[0].textContent).toBe("Existing");
    expect(container.querySelectorAll("dt")[1].textContent).toBe("New");
  });

  it("marks the new copy when it is newer", () => {
    render(OLD, NEW);
    expect(has("file-conflict-incoming-newer")).toBe(true);
    expect(has("file-conflict-existing-newer")).toBe(false);
  });

  it("marks the existing copy when it is newer", () => {
    render(NEW, OLD);
    expect(has("file-conflict-existing-newer")).toBe(true);
    expect(has("file-conflict-incoming-newer")).toBe(false);
  });

  it("marks neither when the dates are equal or one is unknown", () => {
    render(OLD, { ...OLD });
    expect(has("file-conflict-existing-newer") || has("file-conflict-incoming-newer")).toBe(false);
    render(OLD, { size: 10, modified: null });
    expect(has("file-conflict-existing-newer") || has("file-conflict-incoming-newer")).toBe(false);
  });

  it("leaves out the row of a copy without details, never saying Unknown (#10185)", () => {
    render(OLD, null);
    expect(has("file-conflict-incoming")).toBe(false);
    expect(has("file-conflict-existing")).toBe(true);
    expect(container.textContent).not.toContain("Unknown");
  });

  it("leaves out an incoming folder's row, which has no size or date (#10185)", () => {
    render({ size: null, modified: "2026-12-17T11:17:46Z" }, { size: null, modified: null });
    expect(has("file-conflict-incoming")).toBe(false);
    expect(container.querySelectorAll("dt")).toHaveLength(1);
    expect(container.textContent).not.toContain("Unknown");
  });

  it("renders nothing when neither copy has any known detail (#10185)", () => {
    render({ size: null, modified: null }, { size: null, modified: null });
    expect(has("file-conflict-details")).toBe(false);
  });

  it("marks identical copies: same size and same date (#10185)", () => {
    render(OLD, { ...OLD });
    expect(text("file-conflict-identical")).toBe("Same size and date");
    expect(has("file-conflict-existing-newer") || has("file-conflict-incoming-newer")).toBe(false);
  });

  it("says Same size when both sizes match and neither date is known (#10185)", () => {
    render({ size: 10, modified: null }, { size: 10, modified: null });
    expect(text("file-conflict-identical")).toBe("Same size");
  });

  it("marks nothing identical when the sizes or dates differ, or one date is unknown", () => {
    render(OLD, { ...OLD, size: 99 });
    expect(has("file-conflict-identical")).toBe(false);
    render(OLD, NEW);
    expect(has("file-conflict-identical")).toBe(false);
    render(OLD, { size: OLD.size, modified: null });
    expect(has("file-conflict-identical")).toBe(false);
  });

  it("renders nothing when neither copy has details", () => {
    render(null, null);
    expect(has("file-conflict-details")).toBe(false);
  });
});
