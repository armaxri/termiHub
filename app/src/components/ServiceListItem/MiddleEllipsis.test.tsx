/**
 * MiddleEllipsis and AddressText (#6388): a cut label never shows a gap after
 * "…", never cuts a word of prose and never cuts a short host in its middle.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { MiddleEllipsis } from "./MiddleEllipsis";
import { AddressText } from "./AddressText";
import { withTooltip } from "@/test/tooltip";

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

function parts(text: string): { head: string; tail: string } {
  act(() => root.render(<MiddleEllipsis text={text} />));
  return {
    head: container.querySelector(".middle-ellipsis__head")?.textContent ?? "",
    tail: container.querySelector(".middle-ellipsis__tail")?.textContent ?? "",
  };
}

describe("MiddleEllipsis (#6388)", () => {
  it("cuts prose between words, the space ending the head", () => {
    expect(parts("Edge gateway in the Frankfurt datacenter rack")).toEqual({
      head: "Edge gateway in the Frankfurt ",
      tail: "datacenter rack",
    });
  });

  it("never starts the tail with a space", () => {
    for (const text of [
      "Edge gateway in the Frankfurt datacenter rack",
      "Build Box, Lab switch, Edge gateway in the rack",
      "Postgres on the production database replica in Frankfurt",
      "a b c d e f g h i j k l m n o p q r s",
    ]) {
      const { head, tail } = parts(text);
      expect(head + tail).toBe(text);
      expect(tail, text).not.toMatch(/^\s/u);
    }
  });

  it("keeps a short host and its port whole", () => {
    expect(parts("socks5://localhost:1080")).toEqual({
      head: "socks5://",
      tail: "localhost:1080",
    });
  });

  it("shows a scheme whole or not at all, never as a stub (#6403 review)", () => {
    act(() => root.render(<MiddleEllipsis text="socks5://localhost:1080" />));
    const label = container.querySelector(".middle-ellipsis")!;
    expect(label.classList.contains("middle-ellipsis--whole-head")).toBe(true);
    expect(container.textContent).toBe("socks5://localhost:1080");
    // Prose still ellipsizes its head.
    act(() => root.render(<MiddleEllipsis text="Edge gateway in the Frankfurt datacenter rack" />));
    expect(
      container.querySelector(".middle-ellipsis")!.classList.contains("middle-ellipsis--whole-head")
    ).toBe(false);
  });

  it("leaves a short label whole", () => {
    act(() => root.render(<MiddleEllipsis text="Build Box" />));
    expect(container.querySelector(".middle-ellipsis__tail")).toBeNull();
    expect(container.textContent).toBe("Build Box");
  });
});

/** Give `el` a fake layout: `scroll` px of content in a `client` px box. */
function setLayout(el: HTMLElement, scroll: number, client: number) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scroll });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: client });
}

/** The head of the rendered label, laid out `scroll` px in a `client` px box. */
function head(scroll: number, client: number): HTMLElement {
  const el = container.querySelector<HTMLElement>(".middle-ellipsis__head")!;
  setLayout(el, scroll, client);
  return el;
}

/** Hover the label (React derives onPointerEnter from pointerover), then focus it. */
function hoverAndFocus(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
  });
  act(() => {
    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
}

function tooltipText(): string | null {
  return document.querySelector('[role="tooltip"]')?.textContent ?? null;
}

describe("MiddleEllipsis names a cut text in the shared tooltip (#9821)", () => {
  const TEXT = "Edge gateway in the Frankfurt datacenter rack";

  it("puts no native title on a cut text, and marks it for the audit", () => {
    act(() => root.render(withTooltip(<MiddleEllipsis text={TEXT} />)));
    expect(container.querySelector("[title]")).toBeNull();
    expect(container.querySelector(".middle-ellipsis[data-full-text-tooltip]")).not.toBeNull();
  });

  it("shows the whole text in the shared tooltip once its head is cut", () => {
    act(() => root.render(withTooltip(<MiddleEllipsis text={TEXT} />)));
    hoverAndFocus(head(300, 40));
    // Armed on hover, the tooltip wraps the label: lay its head out again.
    hoverAndFocus(head(300, 40));
    expect(tooltipText()).toContain(TEXT);
  });

  it("shows no tooltip while the head fits", () => {
    act(() => root.render(withTooltip(<MiddleEllipsis text={TEXT} />)));
    hoverAndFocus(head(100, 100));
    expect(tooltipText()).toBeNull();
  });
});

describe("AddressText (#6388)", () => {
  it("never cuts a short host: only the scheme gives way", () => {
    act(() => root.render(<AddressText text="tftp://192.168.1.20:6969" />));
    const host = container.querySelector('[data-part="host"]')!;
    expect(host.textContent).toBe("192.168.1.20");
    expect(host.classList.contains("service-address__fixed")).toBe(true);
    expect(container.textContent).toBe("tftp://192.168.1.20:6969");
  });

  it("drops the scheme of a short host whole, never as a stub (#6403 review)", () => {
    act(() => root.render(<AddressText text="tftp://192.168.1.20:6969" />));
    const address = container.querySelector(".service-address")!;
    expect(address.classList.contains("service-address--whole-scheme")).toBe(true);
    const scheme = container.querySelector('[data-part="scheme"]')!;
    expect(scheme.classList.contains("service-address__scheme")).toBe(true);
  });

  it("still cuts a long host in its middle", () => {
    act(() => root.render(<AddressText text="http://build-server-01.example.com:8080" />));
    const host = container.querySelector('[data-part="host"]')!;
    expect(host.classList.contains("service-address__host")).toBe(true);
    expect(container.textContent).toBe("http://build-server-01.example.com:8080");
  });
});
