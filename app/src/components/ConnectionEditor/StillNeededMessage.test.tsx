import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StillNeededMessage } from "./StillNeededMessage";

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

describe("StillNeededMessage (#7912)", () => {
  it("reads as the plain line, each field a button that goes to it", () => {
    const onGoToField = vi.fn();
    act(() =>
      root.render(
        <StillNeededMessage
          fields={[
            { key: "name", label: "a name" },
            { key: "host", label: "host" },
          ]}
          onGoToField={onGoToField}
        />
      )
    );
    expect(container.textContent).toBe("Still needed: a name, host");
    const buttons = container.querySelectorAll("button");
    expect([...buttons].map((b) => b.textContent)).toEqual(["a name", "host"]);
    expect([...buttons].every((b) => b.type === "button")).toBe(true);
    act(() => buttons[1].click());
    expect(onGoToField).toHaveBeenCalledWith("host");
    act(() => buttons[0].click());
    expect(onGoToField).toHaveBeenLastCalledWith("name");
  });
});
