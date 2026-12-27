import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { drainSonnerRemovalTimers } from "@/test/sonnerTimers";
import { ToastProvider } from "./ToastProvider";
import { toast } from "./toast";
import { getToastHistory, resetToastHistory } from "./toastHistory";

/**
 * No toast is hidden silently (#8553). The stack shows three toasts; before
 * the fix two failures followed by three newer toasts left both failures out
 * of view, with no sign of them and a plain bell.
 */

let container: HTMLDivElement;
let root: Root;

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

/** The titles of the toasts sonner shows in a slot, newest first. */
function visibleTitles(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-sonner-toast][data-visible="true"]')
  )
    .filter((el) => el.getAttribute("data-removed") !== "true")
    .map((el) => el.querySelector("[data-title]")?.textContent ?? "");
}

const moreButton = () =>
  document.querySelector<HTMLButtonElement>('[data-testid="toast-more-button"]');

const dismissAllButton = () =>
  document.querySelector<HTMLButtonElement>('[data-testid="toast-dismiss-all"]');

afterAll(drainSonnerRemovalTimers);

describe("hidden toasts (#8553)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The window is in front: only what the stack holds out of view is unseen.
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    resetToastHistory();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<ToastProvider />));
  });

  afterEach(async () => {
    act(() => toast.dismiss());
    await tick();
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps two failures in view when three info toasts follow", async () => {
    act(() => {
      toast.failure({ title: "Couldn't connect to “prod”", retry: () => {} });
      toast.failure({ title: "Couldn't save “notes.md”", retry: () => {} });
      // toast-policy: background — test fixture
      toast.info("Transfer finished");
      // toast-policy: background — test fixture
      toast.info("Reconnected to “db”");
      // toast-policy: background — test fixture
      toast.success("Downloaded “deploy.log”");
    });
    // Before #8553 both failures stayed out of view behind the newer toasts.
    await waitFor(() => {
      const titles = visibleTitles();
      return (
        titles.length === 3 &&
        titles.includes("Couldn't connect to “prod”") &&
        titles.includes("Couldn't save “notes.md”")
      );
    });
    // The two info toasts held back are counted by the "+N more" row.
    expect(moreButton()?.getAttribute("data-hidden")).toBe("2");
    expect(moreButton()?.getAttribute("data-hidden-failures")).toBe("0");
  });

  it("shows a '+N more' row, in the failure tone, when a failure cannot stay in view", async () => {
    act(() => {
      toast.failure({ title: "Couldn't connect to “prod”", retry: () => {} });
      toast.failure({ title: "Couldn't save “notes.md”", retry: () => {} });
      toast.warning("Some tabs were not restored");
      // toast-policy: undo — test fixture
      toast.info("Closed “zsh”", { action: { label: "Reopen", onClick: () => {} } });
      // toast-policy: background — test fixture
      toast.info("Blocked a plugin request");
    });
    await waitFor(() => {
      const titles = visibleTitles();
      return (
        moreButton() !== null &&
        titles.length === 3 &&
        titles.includes("Closed “zsh”") &&
        !titles.includes("Blocked a plugin request") &&
        !titles.includes("Some tabs were not restored")
      );
    });
    // The plain info was held back; the undo offer stays, and the failures
    // with Retry go ahead of the warning without a button (#8878), so that
    // warning is out of view: the row says so.
    expect(visibleTitles()).not.toContain("Blocked a plugin request");
    expect(visibleTitles()).not.toContain("Some tabs were not restored");
    expect(visibleTitles()).toContain("Couldn't connect to “prod”");
    const more = moreButton()!;
    expect(more.getAttribute("data-hidden")).toBe("2");
    expect(more.getAttribute("data-hidden-failures")).toBe("1");
    expect(more.textContent).toBe("+2 more, 1 failed");
    expect(more.querySelector("svg.ui-meaning-tone--failure")).not.toBeNull();
    // The bell counts the warning nobody saw, with the window in front; it
    // is not a failed action, so not among the bell's failures.
    expect(getToastHistory().missed).toBe(1);
    expect(getToastHistory().missedFailures).toBe(0);
    act(() => more.click());
    expect(getToastHistory().open).toBe(true);
    expect(getToastHistory().missed).toBe(0);
  });

  it("shows no row while every toast is in view", async () => {
    act(() => {
      toast.failure({ title: "Couldn't connect to “prod”" });
      // toast-policy: background — test fixture
      toast.info("Transfer finished");
    });
    await waitFor(() => visibleTitles().length === 2);
    expect(moreButton()).toBeNull();
    expect(getToastHistory().missed).toBe(0);
  });

  it("ends the '+N more' row in Dismiss all, which keeps only the loading toast (#9499)", async () => {
    act(() => {
      toast.loading("Deploying agent…");
      toast.failure({ title: "Couldn't connect to “prod”", retry: () => {} });
      toast.failure({ title: "Couldn't save “notes.md”", retry: () => {} });
      toast.warning("Tunnel “db” stopped");
      toast.warning("Monitor “web” is down");
    });
    await waitFor(() => moreButton() !== null && dismissAllButton() !== null);
    const row = document.querySelector('[data-testid="toast-more"]')!;
    expect(row.contains(moreButton())).toBe(true);
    expect(row.contains(dismissAllButton())).toBe(true);
    // Shown with the row, not only on hover.
    expect(row.classList.contains("th-toast-more--reveal")).toBe(false);
    const button = dismissAllButton()!;
    expect(button.textContent).toBe("Dismiss all");
    expect(button.getAttribute("title")).toContain("stay in Recent notifications");
    expect(button.getAttribute("data-dismissable")).toBe("4");
    const recorded = getToastHistory().entries.length;

    act(() => button.click());
    await waitFor(() => visibleTitles().length === 1);
    expect(visibleTitles()).toEqual(["Deploying agent…"]);
    expect(moreButton()).toBeNull();
    expect(dismissAllButton()).toBeNull();
    expect(getToastHistory().entries).toHaveLength(recorded);
  });

  it("offers Dismiss all on hover or focus of a stack of two, with nothing out of view", async () => {
    act(() => {
      toast.failure({ title: "Couldn't connect to “prod”" });
    });
    await waitFor(() => visibleTitles().length === 1);
    // One toast has its own close button.
    expect(dismissAllButton()).toBeNull();
    act(() => {
      toast.warning("Tunnel “db” stopped");
    });
    await waitFor(() => dismissAllButton() !== null);
    expect(moreButton()).toBeNull();
    const row = document.querySelector('[data-testid="toast-more"]')!;
    expect(row.classList.contains("th-toast-more--reveal")).toBe(true);
    expect(row.closest(".th-toast-region")).not.toBeNull();
  });
});
