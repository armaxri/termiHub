/**
 * The shared off-reason line (#9023, #9319): one foot-note line per off
 * action, each with the id its off Button points at, and nothing while every
 * action is on.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { offReasonOf } from "@/test/offReason";
import { Button } from "./Button";
import { OffReasonNote } from "./OffReasonNote";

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

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function Footer({ reason }: { reason: string | null }) {
  return (
    <>
      <OffReasonNote
        data-testid="note"
        reasons={[null, false, "", reason && { id: "why", text: reason, testId: "go-reason" }]}
      />
      <Button disabledReasonId={reason ? "why" : undefined} data-testid="go">
        Go
      </Button>
    </>
  );
}

describe("OffReasonNote", () => {
  it("says an off action's reason in the shared foot-note, as the button's description", () => {
    act(() => root.render(<Footer reason="Enter the password to connect." />));
    const note = q("note")!;
    expect(note.classList.contains("ui-modal__foot-note")).toBe(true);
    expect(note.children).toHaveLength(1);
    expect(q("go-reason")!.classList.contains("ui-modal__off-reason")).toBe(true);
    expect(offReasonOf(q("go"))).toBe("Enter the password to connect.");
  });

  it("renders nothing while every action is on", () => {
    act(() => root.render(<Footer reason={null} />));
    expect(q("note")).toBeNull();
    expect(offReasonOf(q("go"))).toBeNull();
  });

  it("adds a caller's class for a note outside a dialog footer", () => {
    act(() =>
      root.render(
        <OffReasonNote data-testid="note" className="row-note" reasons={[{ id: "a", text: "A" }]} />
      )
    );
    expect(q("note")!.className).toBe("ui-modal__foot-note row-note");
  });
});
