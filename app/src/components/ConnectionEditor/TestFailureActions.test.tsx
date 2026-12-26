import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StillNeededMessage } from "@/components/ui/StillNeededMessage";
import { TestFailureActions } from "./TestFailureActions";
import type { TestFailure } from "./testResultCopy";

const REFUSED: TestFailure = {
  heading: "Connection refused",
  hint: null,
  command: null,
  raw: "",
  fields: ["port"],
};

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

function byTestId(id: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${id}"]`);
}

describe("a failed Test's 'Go to <field>' (#9104)", () => {
  it("is a link in the Still-needed links' look, and goes to the field", () => {
    const onGoToField = vi.fn();
    act(() =>
      root.render(
        <TestFailureActions failure={REFUSED} fieldLabel="Port" onGoToField={onGoToField} />
      )
    );
    const goTo = byTestId("connection-editor-test-fix") as HTMLButtonElement;
    expect(goTo.textContent).toBe("Go to Port");
    expect(goTo.className).toBe("ui-field-link");
    act(() => goTo.click());
    expect(onGoToField).toHaveBeenCalledOnce();
  });

  it("has the same look as a Still-needed link: one go-to-field look in the footer", () => {
    act(() =>
      root.render(
        <>
          <TestFailureActions failure={REFUSED} fieldLabel="Port" onGoToField={() => {}} />
          <StillNeededMessage
            fields={[{ key: "host", label: "host" }]}
            onGoToField={() => {}}
            testIdPrefix="x-still-needed-"
          />
        </>
      )
    );
    expect(byTestId("connection-editor-test-fix")?.className).toBe(
      byTestId("x-still-needed-host")?.className
    );
  });

  it("is absent when the form shows no field to go to", () => {
    act(() =>
      root.render(<TestFailureActions failure={REFUSED} fieldLabel={null} onGoToField={() => {}} />)
    );
    expect(byTestId("connection-editor-test-fix")).toBeNull();
  });
});
