import { describe, it, expect, beforeEach, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Mock sonner so tests exercise the wrapper's behavior, not real DOM toasts.
const error = vi.fn((_message: unknown, _opts?: unknown) => undefined);
const info = vi.fn((_message: unknown, _opts?: unknown) => undefined);
const success = vi.fn((_message: unknown, _opts?: unknown) => undefined);
const loading = vi.fn((_message: unknown, _opts?: unknown) => "loading-id");
const dismiss = vi.fn((_id?: unknown) => undefined);

vi.mock("sonner", () => ({
  toast: {
    error: (m: unknown, o?: unknown) => error(m, o),
    warning: (m: unknown, o?: unknown) => error(m, o),
    info: (m: unknown, o?: unknown) => info(m, o),
    success: (m: unknown, o?: unknown) => success(m, o),
    loading: (m: unknown, o?: unknown) => loading(m, o),
    dismiss: (id?: unknown) => dismiss(id),
  },
}));

import { toast } from "./toast";
import { getToastHistory, resetToastHistory } from "./toastHistory";
import { getStackEntries } from "./toastStackModel";

/** The text a toast title draws (a string, or the title with its "×N"). */
function titleText(title: unknown): string {
  if (typeof title === "string") return title;
  if (isValidElement(title)) return renderToStaticMarkup(title as ReactElement);
  return String(title as ReactNode);
}

/** The sonner id of each call of `fn`. */
const idsOf = (fn: typeof error) => fn.mock.calls.map((c) => (c[1] as { id: unknown }).id);

const stopFailure = (retry = () => {}) =>
  toast.failure({ title: "Couldn't stop tunnel “db”", reason: "port busy", retry });

describe("toast stack folds repeats (#9228)", () => {
  beforeEach(() => {
    toast.dismiss();
    vi.clearAllMocks();
    resetToastHistory();
  });

  it("shows three identical failures as one toast counting 3", () => {
    const ids = [stopFailure(), stopFailure(), stopFailure()];
    expect(new Set(ids).size).toBe(1);
    // Every raise updates the one toast in place, under one sonner id.
    expect(new Set(idsOf(error)).size).toBe(1);
    expect(getStackEntries()).toHaveLength(1);
    const last = error.mock.calls[2][0];
    expect(titleText(last)).toContain("stop tunnel “db”");
    expect(titleText(last)).toMatch(/aria-hidden="true"[^>]*>×3</);
    expect(titleText(error.mock.calls[0][0])).toBe("Couldn't stop tunnel “db”");
    const { entries } = getToastHistory();
    expect(entries.map((e) => [e.message, e.count])).toEqual([["Couldn't stop tunnel “db”", 3]]);
  });

  it("takes the newest Retry", () => {
    const first = vi.fn();
    const newest = vi.fn();
    stopFailure(first);
    stopFailure(newest);
    const opts = error.mock.calls[1][1] as { action: { onClick: () => void } };
    opts.action.onClick();
    expect(newest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("stacks failures that differ in their reason", () => {
    toast.failure({ title: "Couldn't stop tunnel “db”", reason: "port busy" });
    toast.failure({ title: "Couldn't stop tunnel “db”", reason: "timed out" });
    expect(new Set(idsOf(error)).size).toBe(2);
    expect(getStackEntries()).toHaveLength(2);
  });

  it("folds a repeated success/info toast too", () => {
    // toast-policy: background
    toast.info("Agent “lab” reconnected");
    // toast-policy: background
    toast.info("Agent “lab” reconnected");
    expect(new Set(idsOf(info)).size).toBe(1);
    expect(titleText(info.mock.calls[1][0])).toContain("×2");
  });

  it("never folds an undo offer bound to its moment", () => {
    const offer = () => ({ label: "Reopen", onClick: () => {}, expires: true as const });
    // toast-policy: undo
    toast.success("Closed tab “a”", { action: offer() });
    // toast-policy: undo
    toast.success("Closed tab “a”", { action: offer() });
    expect(new Set(idsOf(success)).size).toBe(2);
  });

  it("starts again after the folded toast is gone", () => {
    const id = stopFailure();
    stopFailure();
    toast.dismiss(id);
    stopFailure();
    expect(titleText(error.mock.calls[2][0])).toBe("Couldn't stop tunnel “db”");
  });

  it("takes down a loading toast resolving into a repeat, and its id reaches the fold", () => {
    const shown = stopFailure();
    toast.loading("Stopping tunnel “db”…", { id: "stop-db" });
    const resolved = toast.failure({
      title: "Couldn't stop tunnel “db”",
      reason: "port busy",
      retry: () => {},
      id: "stop-db",
    });
    expect(resolved).toBe(shown);
    expect(dismiss).toHaveBeenCalledWith(expect.stringMatching(/^stop-db(~\d+)?$/));
    dismiss.mockClear();
    toast.dismiss("stop-db");
    expect(dismiss).toHaveBeenCalledWith(String(shown));
    expect(getStackEntries()).toHaveLength(0);
  });
});
