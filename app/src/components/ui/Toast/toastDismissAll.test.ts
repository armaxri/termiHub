import { describe, it, expect, beforeEach, vi } from "vitest";

// Mock sonner so tests exercise the wrapper's behavior, not real DOM toasts.
const sonner = vi.hoisted(() => ({
  success: vi.fn((_m: unknown, o?: { id?: string | number }) => o?.id ?? "s"),
  info: vi.fn((_m: unknown, o?: { id?: string | number }) => o?.id ?? "i"),
  error: vi.fn((_m: unknown, o?: { id?: string | number }) => o?.id ?? "e"),
  warning: vi.fn((_m: unknown, o?: { id?: string | number }) => o?.id ?? "w"),
  loading: vi.fn((_m: unknown, o?: { id?: string | number }) => o?.id ?? "l"),
  dismiss: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: sonner }));
vi.mock("@/utils/frontendLog", () => ({ frontendError: vi.fn() }));
const announce = vi.hoisted(() => vi.fn());
vi.mock("@/services/announcer", () => ({ announce }));

import { setToastStackCapacity, toast } from "./toast";
import { dismissAllToasts, dismissableToastCount } from "./toastDismissAll";
import { getToastHistory, resetToastHistory } from "./toastHistory";
import { getStackEntries, getStackOverflow, VISIBLE_TOASTS } from "./toastStackModel";

/** Two persistent failures, then three plain info toasts that are held back. */
function failuresBehindInfos(): void {
  toast.failure({ id: "f1", title: "Couldn't connect to “prod”", retry: () => {} });
  toast.warning("Tunnel “db” stopped", { id: "w1" });
  // toast-policy: background — test fixture
  toast.info("Transfer finished", { id: "i1" });
  // toast-policy: background — test fixture
  toast.info("Reconnected to “db”", { id: "i2" });
  // toast-policy: background — test fixture
  toast.info("Job ran", { id: "i3" });
}

describe("Dismiss all (#9499)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    toast.dismiss();
    resetToastHistory();
    setToastStackCapacity(VISIBLE_TOASTS);
  });

  it("takes down every toast on the stack and every held one", () => {
    failuresBehindInfos();
    expect(getStackOverflow().hidden).toBeGreaterThan(0);
    expect(dismissableToastCount()).toBe(5);

    expect(dismissAllToasts()).toBe(5);

    expect(getStackEntries()).toEqual([]);
    expect(getStackOverflow()).toMatchObject({ hidden: 0, hiddenFailures: 0, dismissable: 0 });
    for (const id of ["f1", "w1", "i1", "i2", "i3"]) expect(toast.isActive(id)).toBe(false);
  });

  it("never brings a held toast back on screen while it clears the stack", () => {
    failuresBehindInfos();
    const shown = sonner.info.mock.calls.length;
    dismissAllToasts();
    vi.advanceTimersByTime(60_000);
    expect(sonner.info.mock.calls.length).toBe(shown);
    expect(getStackEntries()).toEqual([]);
  });

  it("keeps loading toasts: work in progress keeps its toast", () => {
    toast.loading("Deploying agent…", { id: "deploy" });
    toast.error("Couldn't start tunnel", { id: "e1" });
    toast.error("Couldn't reach monitor", { id: "e2" });
    expect(dismissableToastCount()).toBe(2);

    expect(dismissAllToasts()).toBe(2);

    expect(getStackEntries().map((e) => e.id)).toEqual(["deploy"]);
    expect(sonner.dismiss).not.toHaveBeenCalledWith("deploy");
    expect(dismissableToastCount()).toBe(0);
  });

  it("leaves every dismissed toast in Recent notifications, with its button", () => {
    failuresBehindInfos();
    const before = getToastHistory().entries;
    dismissAllToasts();
    const after = getToastHistory().entries;
    expect(after.map((e) => e.message)).toEqual(before.map((e) => e.message));
    expect(after.find((e) => e.id === "f1")?.action?.label).toBe("Retry");
  });

  it("tells screen readers how many went and where they are", () => {
    toast.error("Couldn't start tunnel", { id: "e1" });
    toast.error("Couldn't reach monitor", { id: "e2" });
    dismissAllToasts();
    expect(announce).toHaveBeenCalledWith(
      "2 notifications dismissed, still in Recent notifications"
    );
  });

  it("does nothing and says nothing with no toast to dismiss", () => {
    toast.loading("Deploying agent…", { id: "deploy" });
    expect(dismissAllToasts()).toBe(0);
    expect(announce).not.toHaveBeenCalled();
    expect(getStackEntries()).toHaveLength(1);
  });
});
