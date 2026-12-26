import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { drainSonnerRemovalTimers } from "@/test/sonnerTimers";
import { ToastProvider } from "./ToastProvider";
import { HISTORY_TICK_MS, NotificationHistory } from "./NotificationHistory";
import { toast } from "./toast";
import {
  closeNotificationHistory,
  getToastHistory,
  openNotificationHistory,
  resetToastHistory,
} from "./toastHistory";
import { showUndoToast, UNDO_WINDOW_MS } from "@/utils/undoableDelete";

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
    expect(rows[1].querySelector(".sr-only")?.textContent).toMatch(/Error: $/);
    expect(rows[1].textContent).toContain("Couldn't stop tunnel “db”");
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
      const undo = () => ({ label: "Undo", onClick: vi.fn(), expires: true as const });
      toast.info("Deleted “a”", { id: "undo-a", action: undo() });
      toast.info("Deleted “b”", { id: "undo-b", action: undo() });
      toast.dismiss("undo-a");
    });
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);

    const rows = all("notification-history-entry");
    expect(
      rows.map((r) => r.querySelector('[data-testid="notification-history-action"]') !== null)
    ).toEqual([true, false]);
  });

  it("keeps a past notification's Details and link, as its toast drew them (#9109)", async () => {
    const show = vi.fn();
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.failure({
        id: "partial",
        title: "Imported 9 of 12 connections",
        reason: "3 could not be read",
        details: ["“a”: bad port", "“b”: bad host", "“c”: no type"],
        link: { label: "Show", onClick: show },
      });
      toast.dismiss("partial");
    });
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);

    const [row] = all("notification-history-entry");
    const details = row.querySelector('details[data-testid="notification-history-details"]');
    expect(details?.querySelector("summary")?.textContent).toBe("Details");
    expect(Array.from(details?.querySelectorAll("li") ?? []).map((li) => li.textContent)).toEqual([
      "“a”: bad port",
      "“b”: bad host",
      "“c”: no type",
    ]);
    // The details are behind the disclosure, not flattened into the description.
    expect(row.querySelector(".th-toast__summary")?.textContent).toBe("3 could not be read");

    const link = row.querySelector<HTMLButtonElement>('[data-testid="notification-history-link"]');
    expect(link?.textContent).toBe("Show");
    act(() => link?.click());
    expect(show).toHaveBeenCalledTimes(1);
    await waitFor(() => q("notification-history") === null);
  });

  it("shows the toast's decline before its action, in the toast's order (#9109)", async () => {
    const retry = vi.fn();
    const undo = vi.fn();
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.failure({
        id: "partial-undo",
        title: "Imported 9 of 12 connections",
        action: { label: "Retry 3", onClick: retry },
        // toast-decline: undo — test fixture
        cancel: { label: "Undo", onClick: undo },
      });
      toast.dismiss("partial-undo");
    });
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);

    const [row] = all("notification-history-entry");
    const buttons = Array.from(row.querySelectorAll("button")).map((b) => b.dataset.testid);
    expect(buttons).toEqual(["notification-history-cancel", "notification-history-action"]);
    act(() => q("notification-history-cancel")?.click());
    expect(undo).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });

  it("keeps a lasting next step such as Restart to update after its toast went (#9109)", async () => {
    const restart = vi.fn();
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      // toast-policy: background — test fixture: an update finished downloading
      toast.success("Update downloaded and verified", {
        id: "update-ready",
        description: "Restart to finish.",
        action: { label: "Restart to update", onClick: restart },
      });
    });
    // Its toast goes on its own after the action minimum.
    await tick(30_000);
    expect(toast.isActive("update-ready")).toBe(false);

    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);
    const button = q("notification-history-action") as HTMLButtonElement;
    expect(button?.textContent).toBe("Restart to update");
    expect(q("notification-history-expired")).toBeNull();
    act(() => button.click());
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it("says an Undo is no longer available once its window passed (#9109)", async () => {
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      showUndoToast("Deleted “prod-db”", { id: "undo-prod", onUndo: vi.fn() });
    });
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history-action") !== null);
    expect(q("notification-history-action")?.textContent).toBe("Undo");
    expect(q("notification-history-expired")).toBeNull();

    // The panel holds the offer back while it is open (#5914); its window runs once it closes.
    act(() => closeNotificationHistory());
    await waitFor(() => q("notification-history") === null);
    await tick(UNDO_WINDOW_MS + 5_000);
    expect(toast.isActive("undo-prod")).toBe(false);
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history-action") === null);
    expect(q("notification-history-expired")?.textContent).toBe("Undo no longer available");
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

  it('marks the rows the bell counted as missed "New", first, matching the count (#9232)', async () => {
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    act(() => {
      toast.error("Couldn't save “a”");
    });
    focus.mockReturnValue(false);
    act(() => {
      toast.failure({ title: "Couldn't stop tunnel “db”", reason: "port in use" });
      // toast-policy: background — a transfer finished off-screen
      toast.success("Download finished");
    });
    focus.mockReturnValue(true);
    act(() => {
      toast.error("Couldn't save “b”");
    });
    const counted = getToastHistory().missed;
    expect(counted).toBe(2);

    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);
    const rows = all("notification-history-entry");
    const fresh = rows.filter((r) => r.dataset.fresh === "true");
    expect(fresh).toHaveLength(counted);
    expect(all("notification-history-new")).toHaveLength(counted);
    // The missed rows come first, so an older missed failure is not buried.
    expect(rows.slice(0, counted)).toEqual(fresh);
    expect(fresh[1].querySelector(".sr-only")?.textContent).toBe("New, Error: ");
    expect(fresh[1].textContent).toContain("Couldn't stop tunnel “db”");
    expect(rows[counted].textContent).not.toContain("New");

    // The marks clear the next time the panel opens.
    act(() => closeNotificationHistory());
    await waitFor(() => q("notification-history") === null);
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);
    expect(all("notification-history-new")).toHaveLength(0);
    focus.mockRestore();
  });

  it("Clear keeps the rows whose Retry or Restart still stands (#9232)", async () => {
    const retry = vi.fn();
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.failure({ title: "Couldn't connect to “prod”", reason: "refused", retry });
      toast.error("Couldn't save");
    });
    act(() => openNotificationHistory());
    await waitFor(() => all("notification-history-entry").length === 2);
    act(() => q("notification-history-clear")?.click());
    await waitFor(() => all("notification-history-entry").length === 1);
    expect(all("notification-history-entry")[0].textContent).toContain("Couldn't connect");
    // Only standing rows are left: nothing more to clear.
    expect((q("notification-history-clear") as HTMLButtonElement).disabled).toBe(true);
    act(() => (q("notification-history-action") as HTMLButtonElement).click());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("ages the rows' times while the panel stays open (#9232)", async () => {
    render(
      <>
        <ToastProvider />
        <NotificationHistory />
      </>
    );
    act(() => {
      toast.error("Couldn't save");
    });
    act(() => openNotificationHistory());
    await waitFor(() => q("notification-history") !== null);
    const time = () => q("notification-history-entry")?.querySelector("time")?.textContent;
    const first = time();
    await tick(2 * 60_000 + HISTORY_TICK_MS);
    expect(time()).not.toBe(first);
    expect(time()).toBe("2m ago");
  });
});
