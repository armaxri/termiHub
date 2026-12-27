import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act, createRef } from "react";
import { createRoot, Root } from "react-dom/client";
import { ShieldCheck } from "lucide-react";
import { Callout } from "./Callout";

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

function callout(): HTMLElement {
  return container.querySelector<HTMLElement>('[data-testid="c"]')!;
}

describe("Callout (#9675)", () => {
  it("draws the tone as a class and data-tone, with a title and body", () => {
    act(() =>
      root.render(
        <Callout tone="warning" title="Heads up" data-testid="c">
          The body.
        </Callout>
      )
    );
    expect(callout().className).toBe("ui-callout ui-callout--warning");
    expect(callout().getAttribute("data-tone")).toBe("warning");
    expect(callout().querySelector(".ui-callout__title")!.textContent).toBe("Heads up");
    expect(callout().querySelector(".ui-callout__text")!.textContent).toBe("The body.");
    expect(callout().textContent).toBe("Heads upThe body.");
  });

  it("draws the tone's meaning icon by default, hidden from assistive tech", () => {
    act(() => root.render(<Callout tone="danger" data-testid="c" iconTestId="i" />));
    const icon = container.querySelector('[data-testid="i"]')!;
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.querySelector("svg")).not.toBeNull();
  });

  it("draws a caller's icon instead of the default", () => {
    act(() =>
      root.render(
        <Callout tone="success" icon={<ShieldCheck data-testid="own" />} data-testid="c" />
      )
    );
    expect(container.querySelector('[data-testid="own"]')).not.toBeNull();
    expect(container.querySelectorAll(".ui-callout__icon svg")).toHaveLength(1);
  });

  it("omits the title, body and actions rows it was not given", () => {
    act(() => root.render(<Callout tone="info" data-testid="c" />));
    expect(callout().querySelector(".ui-callout__title")).toBeNull();
    expect(callout().querySelector(".ui-callout__text")).toBeNull();
    expect(callout().querySelector(".ui-callout__actions")).toBeNull();
  });

  it("renders actions, the emphasis edge, a role and a caller's layout class", () => {
    act(() =>
      root.render(
        <Callout
          tone="warning"
          emphasis
          role="alert"
          className="host__callout"
          actions={<button type="button">Fix</button>}
          data-testid="c"
        />
      )
    );
    expect(callout().classList.contains("ui-callout--emphasis")).toBe(true);
    expect(callout().classList.contains("host__callout")).toBe(true);
    expect(callout().getAttribute("role")).toBe("alert");
    expect(callout().querySelector(".ui-callout__actions button")!.textContent).toBe("Fix");
  });

  it("renders as a list row and forwards its ref", () => {
    const ref = createRef<HTMLElement>();
    act(() =>
      root.render(
        <ul>
          <Callout as="li" ref={ref} tone="neutral" data-testid="c" />
        </ul>
      )
    );
    expect(callout().tagName).toBe("LI");
    expect(ref.current).toBe(callout());
  });
});
