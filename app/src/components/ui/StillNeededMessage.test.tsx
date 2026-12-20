import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stillNeededLine, stillNeededText } from "./stillNeeded";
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

describe("StillNeededMessage (#7912, #8080)", () => {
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
          testIdPrefix="x-still-needed-"
        />
      )
    );
    expect(container.textContent).toBe("Still needed: a name, host");
    const buttons = container.querySelectorAll("button");
    expect([...buttons].map((b) => b.textContent)).toEqual(["a name", "host"]);
    expect([...buttons].map((b) => b.dataset.testid)).toEqual([
      "x-still-needed-name",
      "x-still-needed-host",
    ]);
    expect([...buttons].every((b) => b.type === "button")).toBe(true);
    act(() => buttons[1].click());
    expect(onGoToField).toHaveBeenCalledWith("host");
    act(() => buttons[0].click());
    expect(onGoToField).toHaveBeenLastCalledWith("name");
  });

  it("says a lead before the line, the links unchanged (#8298)", () => {
    act(() =>
      root.render(
        <StillNeededMessage
          lead="Not saved. "
          fields={[
            { key: "host", label: "host" },
            { key: "username", label: "username" },
          ]}
          onGoToField={vi.fn()}
          testIdPrefix="x-"
        />
      )
    );
    expect(container.textContent).toBe("Not saved. Still needed: host, username");
    expect([...container.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "host",
      "username",
    ]);
  });

  it("says what is wrong after a field's link, and reads as the plain line", () => {
    const fields = [
      { key: "name", label: "a name" },
      { key: "step", label: "step 2 (Run command)", detail: "enter the command" },
    ];
    act(() =>
      root.render(<StillNeededMessage fields={fields} onGoToField={vi.fn()} testIdPrefix="x-" />)
    );
    expect(container.textContent).toBe(
      "Still needed: a name, step 2 (Run command): enter the command"
    );
    expect(container.textContent).toBe(stillNeededLine(fields));
    expect(container.querySelector('[data-testid="x-step"]')?.textContent).toBe(
      "step 2 (Run command)"
    );
  });
});

describe("StillNeededMessage — a wrong value is not missing (#8324)", () => {
  it("names the wrong ones under Fix, after the missing ones, each a link", () => {
    const onGoToField = vi.fn();
    const fields = [
      { key: "port", label: "port", invalid: true },
      { key: "host", label: "host" },
    ];
    act(() =>
      root.render(
        <StillNeededMessage
          lead="Not saved. "
          fields={fields}
          onGoToField={onGoToField}
          testIdPrefix="x-"
        />
      )
    );
    expect(container.textContent).toBe("Not saved. Still needed: host · Fix: port");
    expect(container.textContent).toBe(`Not saved. ${stillNeededLine(fields)}`);
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="x-port"]')!.click());
    expect(onGoToField).toHaveBeenCalledWith("port");
  });

  it("says only Fix when nothing is missing", () => {
    const fields = [{ key: "port", label: "port", invalid: true }];
    act(() =>
      root.render(<StillNeededMessage fields={fields} onGoToField={vi.fn()} testIdPrefix="x-" />)
    );
    expect(container.textContent).toBe("Fix: port");
    expect(stillNeededLine(fields)).toBe("Fix: port");
  });
});

describe("the plain line", () => {
  it("names each field in order", () => {
    expect(stillNeededText(["the folder", "a name"])).toBe("Still needed: the folder, a name");
  });

  it("is null when nothing is needed", () => {
    expect(stillNeededLine([])).toBeNull();
  });
});
