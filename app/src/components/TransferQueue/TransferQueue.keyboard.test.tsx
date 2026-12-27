/**
 * Keyboard and focus in the Transfers panel (#9404): the list is one tab stop
 * with the arrow keys, as the sidebar lists are, and focus never drops to the
 * page when the row holding it goes away, the panel is minimized or it
 * collapses by itself.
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

import { TransferQueue, TRANSFER_PANEL_AUTO_COLLAPSE_MS } from "./TransferQueue";
import { TransferQueueIndicator } from "./TransferQueueIndicator";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { ensureTransfersSubscribed, currentTransfersView } from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";

function entry(id: string, overrides: Partial<TransferEntry> = {}): TransferEntry {
  return fakeTransferEntry(id, {
    sessionId: "sess-a",
    name: `${id}.bin`,
    state: "active",
    transferred: 10,
    totalBytes: 100,
    percent: 10,
    speedBytesPerSec: null,
    ...overrides,
  });
}

let container: HTMLDivElement;
let root: Root;
let transport: FakeTransferTransport;
let teardown: () => void;

function seed(entries: TransferEntry[], minimized = false) {
  act(() => transport.seed(transfersView(entries, minimized)));
}

function render() {
  act(() =>
    root.render(
      <TooltipProvider>
        <TransferQueue />
        <TransferQueueIndicator />
      </TooltipProvider>
    )
  );
}

const flush = () => act(async () => await Promise.resolve());
/** Let `onEachFrame` (the indicator's focus hand-off) run a few frames. */
const frames = () =>
  act(async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(() => r(null)));
  });

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** The tree items in display order. */
function rows(): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));
}

/** The row named `name`. */
function row(name: string): HTMLElement {
  const found = rows().find((el) => el.getAttribute("aria-label")?.startsWith(`${name},`));
  if (!found) throw new Error(`no row ${name}`);
  return found;
}

function key(target: Element, k: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });
}

function focus(el: HTMLElement) {
  act(() => el.focus());
}

const active = () => document.activeElement;

describe("Transfers panel keyboard and focus (#9404)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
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
  });

  describe("one tab stop", () => {
    it("makes the list one tab stop: one row is tabbable, no row control is", () => {
      seed([entry("a"), entry("b"), entry("c", { state: "failed", error: "boom" })]);
      render();
      const list = query("transfer-queue-list")!;
      const tabbable = Array.from(list.querySelectorAll<HTMLElement>("button, [tabindex]")).filter(
        (el) => el.tabIndex >= 0
      );
      expect(tabbable).toHaveLength(1);
      expect(tabbable[0].getAttribute("role")).toBe("treeitem");
    });

    it("names each row with its file and state", () => {
      seed([entry("a"), entry("b", { state: "failed", error: "boom" })]);
      render();
      expect(rows().map((el) => el.getAttribute("aria-label"))).toEqual([
        "b.bin, failed",
        "a.bin, transferring",
      ]);
    });

    it("moves between rows with Up and Down", () => {
      seed([entry("a"), entry("b"), entry("c")]);
      render();
      const [first, second] = rows();
      focus(first);
      key(first, "ArrowDown");
      expect(active()).toBe(second);
      expect(second.tabIndex).toBe(0);
      expect(first.tabIndex).toBe(-1);
      key(second, "ArrowUp");
      expect(active()).toBe(first);
    });

    it("reaches a row's controls with Right and comes back with Left", () => {
      seed([entry("a")]);
      render();
      const a = row("a.bin");
      focus(a);
      key(a, "ArrowRight");
      expect(active()?.getAttribute("aria-label")).toBe("Pause a.bin");
      key(active()!, "ArrowRight");
      expect(active()?.getAttribute("aria-label")).toBe("Cancel a.bin");
      key(active()!, "ArrowRight");
      expect(active()?.getAttribute("aria-label")).toBe("Cancel a.bin");
      key(active()!, "ArrowLeft");
      expect(active()?.getAttribute("aria-label")).toBe("Pause a.bin");
      key(active()!, "ArrowLeft");
      expect(active()).toBe(a);
    });

    it("moves to the next row with Down from a control", () => {
      seed([entry("a"), entry("b")]);
      render();
      const [first, second] = rows();
      focus(first);
      key(first, "ArrowRight");
      key(active()!, "ArrowDown");
      expect(active()).toBe(second);
    });

    it("opens a folder row's files with Enter and moves into them", () => {
      const group = { id: "g1", name: "site", destination: "/srv/site" };
      seed([entry("a", { group }), entry("b", { group })]);
      render();
      const folder = row("site");
      expect(folder.getAttribute("aria-expanded")).toBe("false");
      focus(folder);
      key(folder, "Enter");
      expect(row("site").getAttribute("aria-expanded")).toBe("true");
      key(row("site"), "ArrowDown");
      expect(active()?.getAttribute("aria-level")).toBe("2");
    });
  });

  describe("focus after a row goes away", () => {
    const done = (id: string) => entry(id, { state: "completed", percent: 100 });

    it("moves focus to the next row after Remove", async () => {
      seed([done("a"), done("b"), done("c")]);
      render();
      const [first, second] = rows();
      const nextName = second.getAttribute("aria-label");
      focus(first);
      key(first, "ArrowRight");
      const remove = active() as HTMLButtonElement;
      expect(remove.getAttribute("data-testid")).toBe("transfer-remove");
      act(() => remove.click());
      await flush();
      expect(rows()).toHaveLength(2);
      expect(active()).not.toBe(document.body);
      expect(active()?.getAttribute("aria-label")).toBe(nextName);
    });

    it("moves focus to the row before when the last row is removed", async () => {
      seed([done("a"), done("b")]);
      render();
      const [first, last] = rows();
      focus(last);
      key(last, "ArrowRight");
      act(() => (active() as HTMLButtonElement).click());
      await flush();
      expect(active()).toBe(first);
    });

    it("keeps focus in the row when its control changes (Pause turns Resume)", () => {
      seed([entry("a")]);
      render();
      const a = row("a.bin");
      focus(a);
      key(a, "ArrowRight");
      expect(active()?.getAttribute("aria-label")).toBe("Pause a.bin");
      seed([entry("a", { state: "paused" })]);
      expect(active()?.getAttribute("aria-label")).toBe("Resume a.bin");
    });

    it("keeps focus on Clear finished once nothing finished is left", async () => {
      seed([entry("a"), done("b")]);
      render();
      const clear = query("transfer-clear-finished") as HTMLButtonElement;
      focus(clear);
      act(() => clear.click());
      await flush();
      expect(Object.keys(currentTransfersView().queue)).toEqual(["a"]);
      expect(active()).toBe(clear);
      expect(clear.getAttribute("aria-disabled")).toBe("true");
    });
  });

  describe("collapsing", () => {
    it("hands focus to the status-bar indicator on Minimize", async () => {
      seed([entry("a")]);
      render();
      const minimize = query("transfer-minimize") as HTMLButtonElement;
      focus(minimize);
      act(() => minimize.click());
      await flush();
      await frames();
      expect(query("transfer-queue")).toBeNull();
      expect(active()).toBe(query("transfer-queue-indicator"));
    });

    describe("auto-collapse", () => {
      beforeEach(() => vi.useFakeTimers());
      afterEach(() => vi.useRealTimers());

      it("waits while focus is in the panel, then collapses once it leaves", () => {
        const outside = document.createElement("button");
        document.body.appendChild(outside);
        seed([entry("a")]);
        render();
        focus(rows()[0]);
        seed([entry("a", { state: "completed", percent: 100 })]);
        act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS * 2));
        expect(currentTransfersView().minimized).toBe(false);
        expect(active()).toBe(rows()[0]);
        focus(outside);
        act(() => vi.advanceTimersByTime(TRANSFER_PANEL_AUTO_COLLAPSE_MS));
        expect(currentTransfersView().minimized).toBe(true);
        outside.remove();
      });
    });
  });
});
