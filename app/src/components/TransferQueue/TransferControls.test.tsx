import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TransferControls } from "./TransferControls";
import { TooltipProvider } from "@/components/ui";
import type { TransferQueueState } from "@/types/transfer";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function handlers() {
  return {
    onPause: vi.fn(),
    onResume: vi.fn(),
    onCancel: vi.fn(),
    onRetry: vi.fn(),
    onRemove: vi.fn(),
  };
}

function render(
  state: TransferQueueState,
  h = handlers(),
  extra: {
    retryUnavailableReason?: string | null;
    name?: string;
    folder?: boolean;
    controlTabIndex?: -1;
    onReveal?: () => void;
    revealLabel?: string;
  } = {}
) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TransferControls state={state} name="report.pdf" {...h} {...extra} />
      </TooltipProvider>
    );
  });
  return h;
}

describe("TransferControls", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  // #8316: cancelling stops the transfer, so Cancel draws the stop square of
  // MEANING_ICONS.stop, never the X that means Close or Dismiss.
  it.each(["active", "paused", "queued"] as const)("Cancel draws the stop glyph (%s)", (state) => {
    render(state);
    const svg = query("transfer-cancel")?.querySelector("svg");
    expect(svg?.classList.contains("lucide-stop")).toBe(true);
    expect(svg?.getAttribute("fill")).toBe("currentColor");
    expect(svg?.classList.contains("lucide-x")).toBe(false);
  });

  it("active state shows Pause + Cancel only", () => {
    render("active");
    expect(query("transfer-pause")).not.toBeNull();
    expect(query("transfer-cancel")).not.toBeNull();
    expect(query("transfer-resume")).toBeNull();
    expect(query("transfer-retry")).toBeNull();
    expect(query("transfer-remove")).toBeNull();
  });

  it("paused state shows Resume + Cancel only", () => {
    render("paused");
    expect(query("transfer-resume")).not.toBeNull();
    expect(query("transfer-cancel")).not.toBeNull();
    expect(query("transfer-pause")).toBeNull();
    expect(query("transfer-remove")).toBeNull();
  });

  it("queued state shows only Cancel", () => {
    render("queued");
    expect(query("transfer-cancel")).not.toBeNull();
    expect(query("transfer-pause")).toBeNull();
    expect(query("transfer-resume")).toBeNull();
    expect(query("transfer-retry")).toBeNull();
    expect(query("transfer-remove")).toBeNull();
  });

  it("completed state shows only Remove", () => {
    render("completed");
    expect(query("transfer-remove")).not.toBeNull();
    expect(query("transfer-cancel")).toBeNull();
    expect(query("transfer-retry")).toBeNull();
    expect(query("transfer-pause")).toBeNull();
  });

  it("failed state shows Retry + Remove", () => {
    render("failed");
    expect(query("transfer-retry")).not.toBeNull();
    expect(query("transfer-remove")).not.toBeNull();
    expect(query("transfer-cancel")).toBeNull();
  });

  it("cancelled state shows Retry + Remove", () => {
    render("cancelled");
    expect(query("transfer-retry")).not.toBeNull();
    expect(query("transfer-remove")).not.toBeNull();
    expect(query("transfer-pause")).toBeNull();
  });

  it("routes each control click to its matching handler", () => {
    const h = render("active");
    act(() => query("transfer-pause")?.click());
    expect(h.onPause).toHaveBeenCalledTimes(1);
    act(() => query("transfer-cancel")?.click());
    expect(h.onCancel).toHaveBeenCalledTimes(1);
  });

  it("routes Retry and Remove on a failed row to their handlers", () => {
    const h = render("failed");
    act(() => query("transfer-retry")?.click());
    expect(h.onRetry).toHaveBeenCalledTimes(1);
    act(() => query("transfer-remove")?.click());
    expect(h.onRemove).toHaveBeenCalledTimes(1);
  });

  // #3304: every Transfer Queue row is a queued transfer (SFTP since
  // FTP, remote copy) that honours pause/resume/retry, so the controls render
  // for every row — there is no longer a per-connection-type gate.
  describe("every queued transfer (SFTP and FTP)", () => {
    it("active state shows Pause and Cancel", () => {
      render("active");
      expect(query("transfer-pause")).not.toBeNull();
      expect(query("transfer-cancel")).not.toBeNull();
    });

    it("paused state shows Resume and Cancel", () => {
      render("paused");
      expect(query("transfer-resume")).not.toBeNull();
      expect(query("transfer-cancel")).not.toBeNull();
    });

    it("failed state shows Retry and Remove", () => {
      render("failed");
      expect(query("transfer-retry")).not.toBeNull();
      expect(query("transfer-remove")).not.toBeNull();
    });

    it("cancelled state shows Retry and Remove", () => {
      render("cancelled");
      expect(query("transfer-retry")).not.toBeNull();
      expect(query("transfer-remove")).not.toBeNull();
    });

    it("queued state shows Cancel only", () => {
      render("queued");
      expect(query("transfer-cancel")).not.toBeNull();
      expect(query("transfer-pause")).toBeNull();
    });
  });
  // #5625: a trash can reads as "delete the file". Removing a finished
  // row only drops it from the list, so the control says exactly that.
  it("Remove reads as 'remove from list', not as deleting the file", () => {
    render("completed");
    const remove = query("transfer-remove");
    expect(remove?.getAttribute("aria-label")).toBe("Remove report.pdf from the list");
    expect(remove?.querySelector(".lucide-trash-2")).toBeNull();
    expect(remove?.querySelector(".lucide-list-x")).not.toBeNull();
  });

  // #7299: a server that cannot replace the remote file in one step gets it
  // written in place, so Cancel says the file may be left partly written.
  it("Cancel warns that an in-place transfer may leave the remote file partial", () => {
    act(() => {
      root.render(
        <TooltipProvider>
          <TransferControls state="active" name="report.pdf" inPlace {...handlers()} />
        </TooltipProvider>
      );
    });
    expect(query("transfer-cancel")?.getAttribute("aria-label")).toBe(
      "Cancel report.pdf (the remote file may be left partly written)"
    );
  });

  it("Cancel of a staged transfer reads plainly", () => {
    render("active");
    expect(query("transfer-cancel")?.getAttribute("aria-label")).toBe("Cancel report.pdf");
  });

  // #9404: a list of rows read by a screen reader must say which file each
  // button acts on, not "Pause transfer" on every row.
  describe("every control names the file it acts on (#9404)", () => {
    const label = (testId: string) => query(testId)?.getAttribute("aria-label");

    it("names the file on Pause, Resume, Cancel, Retry and Remove", () => {
      render("active");
      expect(label("transfer-pause")).toBe("Pause report.pdf");
      expect(label("transfer-cancel")).toBe("Cancel report.pdf");
      render("paused");
      expect(label("transfer-resume")).toBe("Resume report.pdf");
      render("failed");
      expect(label("transfer-retry")).toBe("Retry report.pdf");
      expect(label("transfer-remove")).toBe("Remove report.pdf from the list");
    });

    it("puts the name after the reveal verb", () => {
      render("completed", handlers(), { onReveal: vi.fn(), revealLabel: "Reveal in Finder" });
      expect(label("transfer-reveal")).toBe("Reveal report.pdf in Finder");
    });

    it("says folder before a folder row's name", () => {
      render("active", handlers(), { name: "site", folder: true });
      expect(label("transfer-cancel")).toBe("Cancel folder site");
    });

    it("keeps the tooltips the short verb", () => {
      render("active");
      const pause = query("transfer-pause") as HTMLButtonElement;
      act(() => {
        pause.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      });
      const tips = Array.from(document.querySelectorAll('[role="tooltip"]')).map(
        (el) => el.textContent
      );
      expect(tips).toContain("Pause");
    });
  });

  // #9404: in a roving list the row is the tab stop; its controls are not.
  it("takes its controls out of the Tab order inside a roving list", () => {
    render("failed", handlers(), { controlTabIndex: -1 });
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button.tabIndex).toBe(-1);
    render("failed");
    for (const button of Array.from(container.querySelectorAll("button"))) {
      expect(button.tabIndex).toBe(0);
    }
  });

  // #8961: a Retry that cannot help keeps its place, unavailable with a reason.
  describe("a failed row whose Retry cannot help", () => {
    const REASON = "Retry won't help until the path exists.";
    const order = () =>
      Array.from(container.querySelectorAll("button")).map((b) => b.getAttribute("data-testid"));

    it("keeps Retry and Remove in the same order as a retryable row", () => {
      render("failed");
      const retryable = order();
      render("failed", handlers(), { retryUnavailableReason: REASON });
      expect(order()).toEqual(retryable);
      expect(order()).toEqual(["transfer-retry", "transfer-remove"]);
    });

    it("marks Retry aria-disabled and ignores a click", () => {
      const h = render("failed", handlers(), { retryUnavailableReason: REASON });
      const retry = query("transfer-retry") as HTMLButtonElement;
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      // Still focusable, so its tooltip shows on keyboard focus.
      expect(retry.disabled).toBe(false);
      act(() => retry.click());
      expect(h.onRetry).not.toHaveBeenCalled();
    });

    it("shows the reason as Retry's tooltip", () => {
      render("failed", handlers(), { retryUnavailableReason: REASON });
      const retry = query("transfer-retry") as HTMLButtonElement;
      // Radix opens on focus in jsdom, where pointer hover does not open it.
      act(() => {
        retry.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      });
      const tips = Array.from(document.querySelectorAll('[role="tooltip"]')).map(
        (el) => el.textContent
      );
      expect(tips).toContain(REASON);
    });

    it("leaves Retry of a cancelled row available", () => {
      const h = render("cancelled", handlers(), { retryUnavailableReason: REASON });
      const retry = query("transfer-retry") as HTMLButtonElement;
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
      act(() => retry.click());
      expect(h.onRetry).toHaveBeenCalledTimes(1);
    });
  });
});
