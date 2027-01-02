/**
 * The Transfers panel can be sized (#10046): its top edge is the shared resize
 * handle (pointer drag and arrow keys), the height is kept while the panel is
 * minimized and reopened, and it stays between the old cap and about half the
 * window.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/api", () => ({
  transferPause: vi.fn(() => Promise.resolve(true)),
  transferResume: vi.fn(() => Promise.resolve(true)),
  transferCancel: vi.fn(() => Promise.resolve(true)),
  transferRetry: vi.fn(() => Promise.resolve(true)),
}));

import { TransferQueue } from "./TransferQueue";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { ensureTransfersSubscribed } from "@/store/transfersBridge";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";
import {
  TRANSFER_LIST_KEYBOARD_STEP,
  defaultTransferListHeight,
  maxTransferListHeight,
} from "./transferPanelHeight";

const WINDOW_HEIGHT = 800;

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;
let rectSpy: ReturnType<typeof vi.spyOn>;

function seed(count: number, minimized = false) {
  const entries = Array.from({ length: count }, (_, i) =>
    fakeTransferEntry(`t${i}`, { sessionId: "s", name: `t${i}.bin`, state: "active" })
  );
  act(() => transport.seed(transfersView(entries, minimized)));
}

function render() {
  act(() =>
    root.render(
      <TooltipProvider>
        <TransferQueue />
      </TooltipProvider>
    )
  );
}

const handle = () =>
  container.querySelector<HTMLElement>('[data-testid="transfer-queue-resize-handle"]');
const list = () => container.querySelector<HTMLElement>('[data-testid="transfer-queue-list"]')!;

function press(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function mouse(target: EventTarget, type: string, clientY: number) {
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { clientX: 0, clientY, bubbles: true }));
  });
}

describe("Transfers panel resize (#10046)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    rectSpy = vi
      .spyOn(document.documentElement, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 1280, WINDOW_HEIGHT));
    ({ transport, teardown } = installTransferHarness());
    await ensureTransfersSubscribed();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    teardown();
    rectSpy.mockRestore();
  });

  it("puts a keyboard separator on the panel's top edge", () => {
    seed(14);
    render();
    const h = handle()!;
    expect(h).not.toBeNull();
    expect(h.getAttribute("role")).toBe("separator");
    expect(h.getAttribute("aria-orientation")).toBe("horizontal");
    expect(h.getAttribute("tabindex")).toBe("0");
    expect(h.getAttribute("aria-label")).toBe("Resize transfers panel");
    expect(h.getAttribute("aria-valuenow")).toBe(String(defaultTransferListHeight(WINDOW_HEIGHT)));
    expect(h.getAttribute("aria-valuemin")).toBe(String(defaultTransferListHeight(WINDOW_HEIGHT)));
    expect(h.getAttribute("aria-valuemax")).toBe(String(maxTransferListHeight(WINDOW_HEIGHT)));
    // The panel's first element: it is the top edge.
    expect(container.querySelector('[data-testid="transfer-queue"]')?.firstElementChild).toBe(h);
  });

  it("keeps the stylesheet's cap until the user sizes the list", () => {
    seed(3);
    render();
    expect(list().style.maxHeight).toBe("");
    expect(useAppStore.getState().transferPanelHeight).toBeNull();
  });

  it("grows the list with ArrowUp and shrinks it with ArrowDown", () => {
    seed(14);
    render();
    const base = defaultTransferListHeight(WINDOW_HEIGHT);
    press(handle()!, "ArrowUp");
    press(handle()!, "ArrowUp");
    expect(useAppStore.getState().transferPanelHeight).toBe(base + 2 * TRANSFER_LIST_KEYBOARD_STEP);
    expect(list().style.maxHeight).toBe(`${base + 2 * TRANSFER_LIST_KEYBOARD_STEP}px`);
    press(handle()!, "ArrowDown");
    expect(list().style.maxHeight).toBe(`${base + TRANSFER_LIST_KEYBOARD_STEP}px`);
  });

  it("grows the list as its top edge is dragged up, up to about half the window", () => {
    seed(14);
    render();
    const base = defaultTransferListHeight(WINDOW_HEIGHT);
    mouse(handle()!, "mousedown", 600);
    mouse(document, "mousemove", 500);
    expect(list().style.maxHeight).toBe(`${base + 100}px`);
    mouse(document, "mousemove", 0);
    expect(list().style.maxHeight).toBe(`${maxTransferListHeight(WINDOW_HEIGHT)}px`);
    mouse(document, "mousemove", 2000);
    expect(list().style.maxHeight).toBe(`${base}px`);
    mouse(document, "mouseup", 2000);
  });

  it("End opens it to the maximum, Home puts it back to the floor", () => {
    seed(14);
    render();
    press(handle()!, "End");
    expect(useAppStore.getState().transferPanelHeight).toBe(maxTransferListHeight(WINDOW_HEIGHT));
    press(handle()!, "Home");
    expect(useAppStore.getState().transferPanelHeight).toBe(
      defaultTransferListHeight(WINDOW_HEIGHT)
    );
  });

  it("a double-click toggles between the default height and the maximum", () => {
    seed(14);
    render();
    const dbl = () =>
      act(() => {
        handle()!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
    dbl();
    expect(list().style.maxHeight).toBe(`${maxTransferListHeight(WINDOW_HEIGHT)}px`);
    dbl();
    expect(useAppStore.getState().transferPanelHeight).toBeNull();
    expect(list().style.maxHeight).toBe("");
  });

  it("hints that a double-click switches between the default and the largest size (#10068)", async () => {
    seed(14);
    render();
    await act(async () => handle()!.focus());
    const tip = document.querySelector('[role="tooltip"]');
    expect(tip?.textContent).toContain(
      "Drag to resize, double-click to switch between the default and the largest size"
    );
  });

  it("remembers the height when the panel is minimized and reopened", () => {
    seed(14);
    render();
    press(handle()!, "End");
    const chosen = list().style.maxHeight;
    seed(14, true);
    expect(handle()).toBeNull();
    seed(14, false);
    expect(list().style.maxHeight).toBe(chosen);
  });
});
