import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import {
  getToastHistory,
  recordToast,
  resetToastHistory,
} from "@/components/ui/Toast/toastHistory";
import {
  setStackCapacity,
  stackClear,
  stackShow,
  VISIBLE_TOASTS,
} from "@/components/ui/Toast/toastStackModel";
import { NotificationBell } from "./NotificationBell";

let container: HTMLDivElement;
let root: Root;

const bell = () => container.querySelector<HTMLButtonElement>('[data-testid="notification-bell"]');

beforeEach(() => {
  resetToastHistory();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <TooltipProvider>
        <NotificationBell />
      </TooltipProvider>
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("NotificationBell (#6904)", () => {
  it("is a named button that opens the history", () => {
    expect(bell()?.getAttribute("aria-label")).toBe("Recent notifications — click to open");
    expect(bell()?.getAttribute("aria-haspopup")).toBe("dialog");
    act(() => bell()?.click());
    expect(getToastHistory().open).toBe(true);
  });

  it("shows and names the missed count, which opening clears", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => {
      recordToast({ id: "a", kind: "error", message: "Couldn't connect" });
      recordToast({ id: "b", kind: "success", message: "Download finished" });
    });
    expect(bell()?.getAttribute("aria-label")).toBe(
      "Recent notifications, 2 missed — click to open"
    );
    expect(container.querySelector('[data-testid="notification-bell-count"]')?.textContent).toBe(
      "2"
    );
    act(() => bell()?.click());
    expect(container.querySelector('[data-testid="notification-bell-count"]')).toBeNull();
  });

  it("counts a failure held out of view on the stack, in front too, in the failure tone (#8553)", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      act(() => {
        recordToast({ id: "a", kind: "error", message: "Couldn't connect" });
        setStackCapacity(1);
        stackShow({ sonnerId: "a", id: "a", kind: "failure" });
        recordToast({ id: "b", kind: "warning", message: "Tabs not restored" });
        stackShow({ sonnerId: "b", id: "b", kind: "failure" });
      });
      expect(container.querySelector('[data-testid="notification-bell-count"]')?.textContent).toBe(
        "1"
      );
      expect(bell()?.className).toContain("status-bar__item--failure");
      expect(bell()?.getAttribute("data-missed-failures")).toBe("1");
      act(() => bell()?.click());
      expect(container.querySelector('[data-testid="notification-bell-count"]')).toBeNull();
    } finally {
      act(() => {
        stackClear();
        setStackCapacity(VISIBLE_TOASTS);
      });
    }
  });
});
