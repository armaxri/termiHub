/**
 * The Connections / Remote agents split is kept (#10157): the separator's
 * share survives a section collapsing and expanding again, and, kept in the
 * owner's store, it is what the layout saves.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useSectionResize, type SectionShareStore } from "./useSectionResize";

let container: HTMLDivElement;
let root: Root;
let latestFlex: number[] = [];

interface HarnessProps {
  count: number;
  handleIndex: number;
  store?: SectionShareStore;
}

function Harness({ count, handleIndex, store }: HarnessProps) {
  const { flexValues, handleProps } = useSectionResize(count, handleIndex, store);
  latestFlex = flexValues;
  return <div data-testid="handle" {...(handleProps ?? {})} />;
}

function render(props: HarnessProps) {
  act(() => root.render(<Harness {...props} />));
  return container.querySelector('[data-testid="handle"]') as HTMLElement;
}

function press(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

const share = () => Math.round((latestFlex[0] / (latestFlex[0] + latestFlex[1])) * 100);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useSectionResize — the split is kept (#10157)", () => {
  it("keeps the share when the lower section collapses and expands again", () => {
    const handle = render({ count: 2, handleIndex: 0 });
    press(handle, "ArrowDown");
    press(handle, "ArrowDown");
    expect(share()).toBe(60);

    // Remote agents collapses: one section, no pair.
    render({ count: 1, handleIndex: -1 });
    expect(latestFlex).toEqual([1]);

    // And expands again: the separator is where it was.
    render({ count: 2, handleIndex: 0 });
    expect(share()).toBe(60);
  });

  it("draws the stored share and reports every change to the store", () => {
    const onShareChange = vi.fn();
    const handle = render({ count: 2, handleIndex: 0, store: { share: 30, onShareChange } });
    expect(share()).toBe(30);
    expect(handle.getAttribute("aria-valuenow")).toBe("30");

    press(handle, "ArrowDown");
    expect(onShareChange).toHaveBeenLastCalledWith(35);
  });

  it("a stored share survives collapse and reopen", () => {
    const store = { share: 25, onShareChange: vi.fn() };
    render({ count: 2, handleIndex: 0, store });
    render({ count: 1, handleIndex: -1, store });
    render({ count: 2, handleIndex: 0, store });
    expect(share()).toBe(25);
  });

  it("a double-click evens the pair out and stores the default", () => {
    const onShareChange = vi.fn();
    const handle = render({ count: 2, handleIndex: 0, store: { share: 80, onShareChange } });
    act(() => {
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onShareChange).toHaveBeenLastCalledWith(null);
  });

  it("splits evenly without a stored share", () => {
    render({ count: 2, handleIndex: 0, store: { share: null, onShareChange: vi.fn() } });
    expect(latestFlex).toEqual([1, 1]);
  });
});
