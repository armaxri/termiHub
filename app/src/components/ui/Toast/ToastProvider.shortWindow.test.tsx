import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { drainSonnerRemovalTimers } from "@/test/sonnerTimers";
import { ToastProvider } from "./ToastProvider";
import { toast } from "./toast";
import { getToastHistory, resetToastHistory } from "./toastHistory";
import { getStackCapacity, getStackOverflow } from "./toastStackModel";

/**
 * A short window (#8766): the stack shows one toast and a "+N more" row that
 * expands it in place, instead of three toasts over most of the terminal.
 * jsdom has no layout, so the window height is set on `innerHeight`.
 */

let container: HTMLDivElement;
let root: Root;
let height: number;

async function tick(ms = 25) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function waitFor(predicate: () => boolean, attempts = 60) {
  for (let i = 0; i < attempts; i++) {
    if (predicate()) return;
    await tick();
  }
  throw new Error("waitFor: condition not met within budget");
}

function visibleTitles(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-sonner-toast][data-visible="true"]')
  )
    .filter((el) => el.getAttribute("data-removed") !== "true")
    .map((el) => el.querySelector("[data-title]")?.textContent ?? "");
}

const moreButton = () =>
  document.querySelector<HTMLButtonElement>('[data-testid="toast-more-button"]');

function raiseThree() {
  act(() => {
    toast.error("Could not connect to “prod-db”", {
      duration: Infinity,
      action: { label: "Retry", onClick: () => {} },
    });
    // toast-policy: undo — test fixture
    toast.info("Closed 3 tabs", {
      duration: Infinity,
      action: { label: "Reopen all", onClick: () => {} },
    });
    // toast-policy: background — test fixture
    toast.info("Saved “deploy.log”", { duration: Infinity });
  });
}

function mount(windowHeight: number) {
  height = windowHeight;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<ToastProvider />));
}

afterAll(drainSonnerRemovalTimers);

describe("toast stack in a short window (#8766)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(window, "innerHeight", "get").mockImplementation(() => height);
    resetToastHistory();
  });

  afterEach(async () => {
    act(() => toast.dismiss());
    await tick();
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("shows one toast and a '+2 more' row that expands the stack in place", async () => {
    mount(600);
    raiseThree();
    await waitFor(() => moreButton() !== null && visibleTitles().length === 1);
    expect(getStackCapacity()).toBe(1);
    const more = moreButton()!;
    // The plain confirmation is held back, the undo offer stays in front: the
    // failure behind it is counted, never hidden without a count.
    expect(more.textContent).toBe("+2 more, 1 failed");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(more.getAttribute("aria-label")).toMatch(/2 more notifications — click to show them/);
    expect(more.tabIndex).toBe(0);

    act(() => more.click());
    await waitFor(() => visibleTitles().length === 3);
    expect(getToastHistory().open).toBe(false);
    expect(getStackOverflow().expanded).toBe(true);
    expect(moreButton()).toBeNull();
    // Focus stays in the stack, on the newest toast, after the row went.
    await tick(32);
    const region = document.querySelector('[data-testid="toast-region"]')!;
    expect(region.contains(document.activeElement)).toBe(true);
  });

  // #8878: the workspace import's notice carries Review…; the plain warning
  // raised right after it must not push it behind "+1 more".
  it("keeps a warning with a button in view ahead of a newer one without", async () => {
    mount(600);
    act(() => {
      toast.warning("Imported 1 workspace", {
        description: "2 tabs wait for your confirmation before they run or connect.",
        action: { label: "Review…", onClick: () => {}, testId: "review" },
      });
      toast.warning("Imported workspace needs attention", {
        description: "A tab in “test” opens “old db”, which no longer exists.",
      });
    });
    await waitFor(() => moreButton() !== null && visibleTitles().length === 1);
    expect(visibleTitles()).toEqual(["Imported 1 workspace"]);
    expect(moreButton()!.textContent).toBe("+1 more, 1 failed");
    // Both still close by their ids, and the history keeps one entry each.
    expect(getToastHistory().entries.map((e) => e.message)).toEqual([
      "Imported workspace needs attention",
      "Imported 1 workspace",
    ]);
    // Expanded, both show.
    act(() => moreButton()!.click());
    await waitFor(() => visibleTitles().length === 2);
  });

  it("collapses again once the stack is empty", async () => {
    mount(600);
    raiseThree();
    await waitFor(() => moreButton() !== null);
    act(() => moreButton()!.click());
    await waitFor(() => visibleTitles().length === 3);
    act(() => toast.dismiss());
    await waitFor(() => visibleTitles().length === 0);
    expect(getStackOverflow().expanded).toBe(false);
    expect(getStackCapacity()).toBe(1);
  });

  it("keeps three toasts and no row in a tall window", async () => {
    mount(800);
    raiseThree();
    await waitFor(() => visibleTitles().length === 3);
    expect(getStackCapacity()).toBe(3);
    expect(moreButton()).toBeNull();
  });
});
