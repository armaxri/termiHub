import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

// Mock sonner so tests exercise the wrapper's behavior, not real DOM toasts.
const info = vi.fn((_message: unknown, _opts?: unknown) => "sonner-id");
const success = vi.fn((_message: unknown, _opts?: unknown) => "sonner-id");

vi.mock("sonner", () => ({
  toast: {
    info: (message: unknown, opts?: unknown) => info(message, opts),
    success: (message: unknown, opts?: unknown) => success(message, opts),
    dismiss: vi.fn(),
  },
}));

import { toast } from "./toast";
import { showUndoToast } from "@/utils/undoableDelete";

/** The description sonner received for the last call of `fn`. */
function lastDescription(fn: typeof info): unknown {
  const opts = fn.mock.calls[fn.mock.calls.length - 1][1] as Record<string, unknown>;
  return opts.description;
}

/** Render `node` and return its host element (unmounted by `done`). */
function render(node: unknown): { host: HTMLElement; done: () => void } {
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(node as ReactNode));
  return { host, done: () => act(() => root.unmount()) };
}

/**
 * Success and info toasts show their `details` behind the same "Details"
 * disclosure as failures (#7197): an import summary's warnings (#8954) must not
 * be dropped just because the summary is an undo offer, not an error.
 */
describe("details on success and info toasts", () => {
  beforeEach(() => {
    toast.dismiss();
    vi.clearAllMocks();
  });

  it("an undo offer lists its details behind Details under the description", () => {
    showUndoToast("Imported 1 workspace", {
      description: "2 tabs wait for your confirmation.",
      details: ["A tab in “test” opens “old db”."],
      testId: "summary",
      onUndo: () => undefined,
    });
    const { host, done } = render(lastDescription(info));
    expect(host.textContent).toContain("2 tabs wait for your confirmation.");
    const details = host.querySelector('details[data-testid="summary-details"]');
    expect(details?.querySelector("summary")?.textContent).toBe("Details");
    expect([...(details?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
      "A tab in “test” opens “old db”.",
    ]);
    done();
  });

  it("a success toast lists its details too", () => {
    // toast-policy: explains-outcome — test fixture
    toast.success("Done", { description: "Two notes.", details: ["one", "two"], testId: "ok" });
    const { host, done } = render(lastDescription(success));
    expect(host.querySelectorAll('[data-testid="ok-details"] li')).toHaveLength(2);
    done();
  });

  it("keeps a plain string description without details", () => {
    // toast-policy: explains-outcome — test fixture
    toast.info("Heads up", { description: "plain" });
    expect(lastDescription(info)).toBe("plain");
  });
});
