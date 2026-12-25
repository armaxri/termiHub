import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { drainSonnerRemovalTimers } from "@/test/sonnerTimers";
import { ToastProvider } from "./ToastProvider";
import { NotificationHistory } from "./NotificationHistory";
import { toast } from "./toast";
import { openNotificationHistory, resetToastHistory } from "./toastHistory";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

/** Advance the fake clock inside act, so sonner's timers and subscription run. */
async function tick(ms = 25) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function waitFor(predicate: () => boolean, attempts = 80) {
  for (let i = 0; i < attempts; i++) {
    if (predicate()) return;
    await tick();
  }
  throw new Error("waitFor: condition not met within budget");
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const all = (testId: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`));

afterAll(drainSonnerRemovalTimers);

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetToastHistory();
});

afterEach(() => {
  toast.dismiss();
  resetToastHistory();
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("toast timers pause while keyboard focus is in the stack (#6904)", () => {
  it("keeps a toast up while its button has focus and lets it go after", async () => {
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.success("Download finished", { duration: 300, testId: "paused-toast" });
    });
    await waitFor(() => q("paused-toast") !== null);
    const close = q("paused-toast")?.querySelector<HTMLButtonElement>("[data-close-button]");
    expect(close).toBeTruthy();

    act(() => close?.focus());
    await tick(700);
    expect(q("paused-toast")).not.toBeNull();

    act(() => close?.blur());
    await waitFor(() => q("paused-toast") === null);
  });
});

describe("Recent notifications panel (#6904)", () => {
  it("lists the session's notifications, newest first, with when they came", async () => {
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.failure({ title: "Couldn't stop tunnel “db”", reason: "port in use" });
      // toast-policy: background — a transfer finished off-screen
      toast.success("Download finished");
    });
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);

    const rows = all("notification-history-entry");
    expect(rows.map((r) => r.dataset.kind)).toEqual(["success", "error"]);
    expect(rows[1].textContent).toContain("Error: Couldn't stop tunnel “db”");
    expect(rows[1].textContent).toContain("port in use");
    expect(rows[0].querySelector("time")?.getAttribute("dateTime")).toBeTruthy();
  });

  it('draws a blocked warning\'s "no" sign in the toast and its row, else the triangle (#8561)', async () => {
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.warning("Blocked a plugin request", { glyph: "blocked", testId: "blocked" });
      toast.warning("Couldn't reopen “Untitled”", { testId: "lost" });
    });
    await waitFor(
      () => document.querySelectorAll('[data-sonner-toast][data-type="warning"]').length === 2
    );
    const toastIcons = Array.from(
      document.querySelectorAll('[data-sonner-toast][data-type="warning"] [data-icon]')
    ).map((icon) => icon.querySelector("svg")?.getAttribute("class") ?? "");
    expect(toastIcons.filter((c) => c.includes("lucide-ban"))).toHaveLength(1);
    expect(toastIcons.filter((c) => c.includes("lucide-triangle-alert"))).toHaveLength(1);

    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);
    const rows = all("notification-history-entry");
    expect(rows.map((r) => r.dataset.glyph)).toEqual([undefined, "blocked"]);
    expect(rows[1].querySelector("svg.lucide-ban")).not.toBeNull();
    expect(rows[1].querySelector("svg.lucide-triangle-alert")).toBeNull();
    expect(rows[0].querySelector("svg.lucide-triangle-alert")).not.toBeNull();
  });

  it("runs a still-valid action from the panel and takes its toast down", async () => {
    const retry = vi.fn();
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.failure({ title: "Couldn't pause monitor", retry, testId: "failed-toast" });
    });
    await waitFor(() => q("failed-toast") !== null);
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history-action") !== null);

    const button = q("notification-history-action") as HTMLButtonElement;
    expect(button.textContent).toBe("Retry");
    expect(button.getAttribute("aria-label")).toBe("Retry: Couldn't pause monitor");
    act(() => button.click());

    expect(retry).toHaveBeenCalledTimes(1);
    await waitFor(() => q("notification-history") === null);
    await waitFor(() => q("failed-toast") === null);
  });

  it("offers an undo only while its toast is still on offer", async () => {
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.info("Deleted “a”", { id: "undo-a", action: { label: "Undo", onClick: vi.fn() } });
      toast.info("Deleted “b”", { id: "undo-b", action: { label: "Undo", onClick: vi.fn() } });
      toast.dismiss("undo-a");
    });
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);

    const rows = all("notification-history-entry");
    expect(
      rows.map((r) => r.querySelector('[data-testid="notification-history-action"]') !== null)
    ).toEqual([true, false]);
  });

  it("says so when there is nothing yet, and Clear empties it", async () => {
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);
    expect(q("notification-history")?.textContent).toContain("No notifications yet");
    expect((q("notification-history-clear") as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      toast.error("Couldn't save");
    });
    await waitFor(() => all("notification-history-entry").length === 1);
    act(() => q("notification-history-clear")?.click());
    await waitFor(() => all("notification-history-entry").length === 0);
  });
});
