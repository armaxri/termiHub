import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { TransferEntryRow, failureReasonText, splitTransferLocation } from "./TransferEntry";
import { permanentFailureHint } from "@/utils/permanentFailureHint";
import { TooltipProvider } from "@/components/ui";
import { tooltipOf } from "@/test/tooltip";
import type { TransferEntry } from "@/types/transfer";
import { installResizeObserverMock } from "@/test/resizeObserver";

function entry(overrides: Partial<TransferEntry> = {}): TransferEntry {
  return {
    id: "t1",
    sessionId: "sess-a",
    direction: "download",
    name: "report.pdf",
    path: "/pub/report.pdf",
    state: "active",
    transferred: 78,
    totalBytes: 100,
    percent: 78,
    speedBytesPerSec: 23 * 1024,
    etaSeconds: null,
    updatedAt: 0,
    ...overrides,
  };
}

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

function render(e: TransferEntry, h = handlers(), host: string | null = null) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TransferEntryRow entry={e} host={host} {...h} />
      </TooltipProvider>
    );
  });
  return h;
}

describe("TransferEntryRow", () => {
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

  // #8079: the state colours the shared bar through its tone, not a CSS override.
  it.each([
    ["active", "ui-progress--accent"],
    // #8474: a pause the user chose is neutral, never amber.
    ["paused", "ui-progress--neutral"],
    ["completed", "ui-progress--success"],
    ["failed", "ui-progress--critical"],
    // #8316: a cancelled transfer was the user's choice, not a failure.
    ["cancelled", "ui-progress--neutral"],
  ] as const)("draws a %s transfer's bar in its tone", (state, toneClass) => {
    render(entry({ state }));
    const bar = container.querySelector('[role="progressbar"]')!;
    expect(bar.classList.contains("ui-progress")).toBe(true);
    expect(bar.classList.contains(toneClass)).toBe(true);
  });

  // #9131: an attempt that failed and is retried says why and which attempt
  // runs next, amber, instead of an empty status and a frozen accent bar.
  it("says a lost connection is being retried, with the attempt, in amber", () => {
    render(
      entry({
        error: "Connection reset by peer",
        errorCode: "connection_lost",
        attempt: 1,
        maxAttempts: 3,
      })
    );
    const status = query("transfer-row-status")!;
    expect(status.textContent).toBe("Connection lost, retrying (2 of 3)…");
    expect(status.hasAttribute("title")).toBe(false);
    expect(tooltipOf(status)).toBe("Connection reset by peer");
    const bar = container.querySelector('[role="progressbar"]')!;
    expect(bar.classList.contains("ui-progress--warning")).toBe(true);
  });

  it("says an untyped failed attempt is being retried", () => {
    render(entry({ error: "boom", attempt: 2, maxAttempts: 3 }));
    expect(query("transfer-row-status")?.textContent).toBe("Retrying (3 of 3)…");
  });

  it("keeps a moving row's status empty once the next attempt moves again", () => {
    render(entry({ attempt: 1, maxAttempts: 3 }));
    expect(query("transfer-row-status")?.textContent).toBe("");
  });

  // #9131: a transfer whose session dropped waits for it to reconnect.
  it("says a parked transfer waits for its host to reconnect", () => {
    render(
      entry({
        state: "paused",
        error: "Waiting for the connection to come back",
        errorCode: "connection_lost",
      }),
      handlers(),
      "build.example.com"
    );
    expect(query("transfer-row-status")?.textContent).toBe(
      "Waiting for build.example.com to reconnect"
    );
    const bar = container.querySelector('[role="progressbar"]')!;
    expect(bar.classList.contains("ui-progress--warning")).toBe(true);
  });

  // #8316: a failed status carries the failure octagon, toned, so it differs
  // from the other states by more than its colour.
  it.each([false, true])(
    "marks a failed status with the failure glyph (compact: %s)",
    (compact) => {
      act(() => {
        root.render(
          <TooltipProvider>
            <TransferEntryRow
              entry={entry({ state: "failed" })}
              compact={compact}
              {...handlers()}
            />
          </TooltipProvider>
        );
      });
      const status = query("transfer-row-status");
      const glyph = status?.querySelector('[data-testid="transfer-row-failed-glyph"]');
      expect(glyph).not.toBeNull();
      expect(glyph?.classList.contains("ui-meaning-tone--failure")).toBe(true);
      expect(glyph?.classList.contains("lucide-octagon-x")).toBe(true);
    }
  );

  it.each(["active", "completed", "cancelled", "queued"] as const)(
    "draws no failure glyph on a %s row",
    (state) => {
      render(entry({ state }));
      expect(query("transfer-row-failed-glyph")).toBeNull();
    }
  );

  it("renders name, path, percent, and throughput for an active transfer", () => {
    render(entry());
    expect(query("transfer-row")?.textContent).toContain("report.pdf");
    expect(tooltipOf(query("transfer-row-path"))).toBe("/pub/report.pdf");
    expect(container.textContent).toContain("78%");
    expect(container.textContent).toContain("23 KB/s");
  });

  // #8806: rows to /srv/data on two hosts must not look the same.
  describe("host (#8806)", () => {
    function renderWithHost(e: TransferEntry, host: string | null, hideHost = false) {
      act(() => {
        root.render(
          <TooltipProvider>
            <TransferEntryRow entry={e} host={host} hideHost={hideHost} {...handlers()} />
          </TooltipProvider>
        );
      });
    }

    it("names the host before the folder and in the path's tooltip", () => {
      renderWithHost(entry({ path: "/srv/data/report.pdf" }), "Build Box");
      const path = query("transfer-row-path");
      expect(query("transfer-row-host")?.textContent).toBe("Build Box");
      expect(path?.textContent).toBe("Build Box · /srv/data");
      expect(tooltipOf(path)).toBe("Build Box · /srv/data/report.pdf");
    });

    it.each([
      ["upload", "Upload to Build Box"],
      ["download", "Download from Build Box"],
    ] as const)("names the host in the %s arrow", (direction, label) => {
      renderWithHost(entry({ direction }), "Build Box");
      const arrow = container.querySelector(".transfer-row__dir");
      expect(arrow?.getAttribute("aria-label")).toBe(label);
      expect(arrow?.hasAttribute("title")).toBe(false);
      expect(tooltipOf(arrow)).toBe(label);
    });

    it("leaves the host out of the column when the panel header names it", () => {
      renderWithHost(entry({ path: "/srv/data/report.pdf" }), "Build Box", true);
      expect(query("transfer-row-host")).toBeNull();
      expect(query("transfer-row-path")?.textContent).toBe("/srv/data");
      // The arrow still says where the file goes.
      expect(container.querySelector(".transfer-row__dir")?.getAttribute("aria-label")).toBe(
        "Download from Build Box"
      );
    });

    it("shows the host alone for a row with no path", () => {
      renderWithHost(entry({ path: undefined }), "Build Box");
      expect(query("transfer-row-path")?.textContent).toBe("Build Box");
    });

    it("keeps the plain arrow and column for an unknown host", () => {
      renderWithHost(entry(), null);
      expect(query("transfer-row-host")).toBeNull();
      expect(container.querySelector(".transfer-row__dir")?.getAttribute("aria-label")).toBe(
        "Download"
      );
    });
  });

  it("shows transferred/total byte count and an ETA for an active determinate transfer", () => {
    render(
      entry({
        transferred: 45 * 1024 * 1024,
        totalBytes: 120 * 1024 * 1024,
        percent: 37,
        etaSeconds: 185,
      })
    );
    const bytes = query("transfer-row-bytes");
    expect(bytes?.textContent).toContain("MB / "); // both transferred and total
    expect(bytes?.textContent).toContain("45");
    expect(bytes?.textContent).toContain("120");
    // formatElapsed(185) → "3m 05s"; wrapped as "~3m 05s left"
    expect(query("transfer-row-eta")?.textContent).toContain("left");
    expect(query("transfer-row-eta")?.textContent).toContain("3m");
  });

  it("shows transferred-only bytes and no ETA for an indeterminate transfer", () => {
    render(
      entry({
        state: "active",
        percent: null,
        totalBytes: null,
        transferred: 45 * 1024 * 1024,
        etaSeconds: null,
      })
    );
    const bytes = query("transfer-row-bytes");
    expect(bytes?.textContent).toContain("45");
    expect(bytes?.textContent).toContain("MB");
    expect(bytes?.textContent).not.toContain(" / "); // no total → no separator
    expect(query("transfer-row-eta")?.textContent?.trim()).toBe("");
  });

  it("shows no ETA for a completed transfer", () => {
    render(entry({ state: "completed", percent: 100, transferred: 100, etaSeconds: null }));
    expect(query("transfer-row-eta")).toBeNull();
  });

  // #8392: a finished row drops its empty speed and ETA cells, so the name and a
  // one-line status take the room at the minimum window.
  it.each(["completed", "failed", "cancelled"] as const)(
    "a %s row drops the speed and ETA cells",
    (state) => {
      render(entry({ state, speedBytesPerSec: null, etaSeconds: null }));
      const row = query("transfer-row")!;
      expect(row.classList.contains("transfer-row--settled")).toBe(true);
      expect(container.querySelector(".transfer-row__speed")).toBeNull();
      expect(query("transfer-row-eta")).toBeNull();
    }
  );

  it.each(["active", "paused", "queued"] as const)("a %s row keeps speed and ETA", (state) => {
    render(entry({ state }));
    expect(query("transfer-row")?.classList.contains("transfer-row--settled")).toBe(false);
    expect(container.querySelector(".transfer-row__speed")).not.toBeNull();
    expect(query("transfer-row-eta")).not.toBeNull();
  });

  it("a failed row with a reason is settled too", () => {
    render(entry({ state: "failed", error: "Connection reset by peer", speedBytesPerSec: null }));
    const row = query("transfer-row")!;
    expect(row.classList.contains("transfer-row--with-reason")).toBe(true);
    expect(row.classList.contains("transfer-row--settled")).toBe(true);
    expect(query("transfer-row-eta")).toBeNull();
  });

  it("keeps a finished row's status and glyph on one line (#8392)", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "TransferQueue.css"),
      "utf8"
    );
    const rule = css.match(/\.transfer-row--settled \.transfer-row__status\s*\{([^}]*)\}/);
    expect(rule?.[1]).toContain("white-space: nowrap");
    // #8473: it spans the dropped speed and ETA columns of the shared grid.
    expect(rule?.[1]).toContain("grid-column: speed / actions");
  });

  // #8473: every row lays its cells on its list's tracks, so columns line up.
  it("lays every wide row on its list's shared column grid", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "TransferQueue.css"),
      "utf8"
    );
    const subgrid = css.match(
      /\.transfer-queue__item,\s*\.transfer-queue__list \.transfer-row\s*\{([^}]*)\}/
    );
    expect(subgrid?.[1]).toContain("grid-template-columns: subgrid");
    for (const cell of ["name", "path", "bar", "pct", "bytes", "speed", "eta", "status"]) {
      expect(css).toMatch(new RegExp(`grid-column: ${cell};`));
    }
  });

  // #8474: amber only when the pause carries a reason (waiting on credentials, #3876).
  it("draws a pause that carries a reason amber", () => {
    render(entry({ state: "paused", error: "Waiting for credentials" }));
    const bar = container.querySelector('[role="progressbar"]')!;
    expect(bar.classList.contains("ui-progress--warning")).toBe(true);
  });

  // #8961: Retry and Remove sit in the same spots on every failed row; a Retry
  // that cannot help stays first but unavailable, with the reason as its tooltip.
  const actionOrder = () =>
    Array.from(container.querySelectorAll(".transfer-row__actions button")).map((b) =>
      b.getAttribute("data-testid")
    );

  describe("what a failure leaves behind (#9135)", () => {
    const failed = {
      state: "failed",
      error: "Connection reset by peer",
      speedBytesPerSec: null,
    } as const;

    it("says how much a failed download keeps for Retry and that Remove discards it", () => {
      render(entry({ ...failed, transferred: 312 * 1024 * 1024, totalBytes: 700 * 1024 * 1024 }));
      expect(query("transfer-row-leftover")?.textContent).toBe(
        "312.0 MB kept to resume. Remove discards it."
      );
    });

    it("leads with freeing space after a full disk on this computer", () => {
      render(
        entry({
          ...failed,
          error: "No space left on device",
          errorCode: "disk_full",
          errorSide: "local",
          transferred: 1024 * 1024,
        })
      );
      expect(query("transfer-row-leftover")?.textContent).toBe(
        "Free space, then Retry, or Remove to discard the 1.0 MB kept."
      );
    });

    it("says nothing is kept by a download that wrote nothing", () => {
      render(entry({ ...failed, transferred: 0 }));
      expect(query("transfer-row-leftover")).toBeNull();
    });

    it("says a failed in-place upload may have left the remote file partly written", () => {
      render(entry({ ...failed, direction: "upload", inPlace: true }));
      expect(query("transfer-row-leftover")?.textContent).toContain(
        "the remote file may be left partly written. Retry to finish it."
      );
    });

    it("says nothing of a staged upload, which leaves the remote file as it was", () => {
      render(entry({ ...failed, direction: "upload" }));
      expect(query("transfer-row-leftover")).toBeNull();
    });
  });

  it("keeps Retry before Remove whether or not a retry may help", () => {
    render(entry({ state: "failed", error: "Connection reset by peer", speedBytesPerSec: null }));
    const retryable = actionOrder();
    render(entry({ state: "failed", error: "Permission denied", speedBytesPerSec: null }));
    const permanent = actionOrder();
    expect(retryable).toEqual(["transfer-retry", "transfer-remove"]);
    expect(permanent).toEqual(retryable);
  });

  it("shows an unhelpful Retry unavailable, described by the reason", () => {
    render(entry({ state: "failed", error: "Permission denied", speedBytesPerSec: null }));
    const retry = query("transfer-retry")!;
    expect(retry.getAttribute("aria-label")).toBe("Retry report.pdf");
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.hasAttribute("disabled")).toBe(false);
    const described = (retry.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(described).toContain("Retry won't help until the permissions allow it.");
  });

  it("keeps a Retry that may help available", () => {
    render(entry({ state: "failed", error: "Connection reset by peer", speedBytesPerSec: null }));
    const retry = query("transfer-retry")!;
    expect(retry.getAttribute("aria-label")).toBe("Retry report.pdf");
    expect(retry.hasAttribute("aria-disabled")).toBe(false);
  });

  it("active state shows Pause + Cancel", () => {
    render(entry({ state: "active" }));
    expect(query("transfer-pause")).not.toBeNull();
    expect(query("transfer-cancel")).not.toBeNull();
    expect(query("transfer-resume")).toBeNull();
    expect(query("transfer-retry")).toBeNull();
    expect(query("transfer-remove")).toBeNull();
  });

  it("paused state shows Resume + Cancel and a paused status", () => {
    render(entry({ state: "paused", percent: 31 }));
    expect(query("transfer-resume")).not.toBeNull();
    expect(query("transfer-cancel")).not.toBeNull();
    expect(query("transfer-pause")).toBeNull();
    expect(query("transfer-row-status")?.textContent?.toLowerCase()).toContain("paused");
  });

  it("a paused row that needs credentials shows why, with Resume still offered", () => {
    const reason = "Needs credentials — open the connection to resume";
    render(entry({ state: "paused", percent: 31, error: reason }));
    const status = query("transfer-row-status");
    expect(status?.textContent).toContain(reason);
    // Cut at the cell's cap, it names itself in the shared tooltip (#9192), not
    // in a native title as well.
    expect(status?.querySelector("[data-full-text-tooltip]")?.textContent).toBe(reason);
    expect(status?.hasAttribute("title")).toBe(false);
    expect(query("transfer-resume")).not.toBeNull();
    expect(query("transfer-cancel")).not.toBeNull();
  });

  it("queued state shows only Cancel and a queued status", () => {
    render(entry({ state: "queued", percent: null, transferred: 0, speedBytesPerSec: null }));
    expect(query("transfer-cancel")).not.toBeNull();
    expect(query("transfer-pause")).toBeNull();
    expect(query("transfer-resume")).toBeNull();
    expect(query("transfer-row-status")?.textContent?.toLowerCase()).toContain("queued");
  });

  it("completed state shows 100% + done status and only a Remove control", () => {
    render(entry({ state: "completed", percent: 100, transferred: 100, speedBytesPerSec: null }));
    expect(container.textContent).toContain("100%");
    expect(query("transfer-row-status")?.textContent?.toLowerCase()).toContain("done");
    expect(query("transfer-remove")).not.toBeNull();
    expect(query("transfer-pause")).toBeNull();
    expect(query("transfer-cancel")).toBeNull();
  });

  it("failed state shows the error, attempt counter, and Retry + Remove", () => {
    render(
      entry({
        state: "failed",
        percent: 62,
        error: "connection reset",
        attempt: 2,
        maxAttempts: 3,
        speedBytesPerSec: null,
      })
    );
    const status = query("transfer-row-status");
    expect(status?.textContent?.toLowerCase()).toContain("failed");
    // The count reads as tries, not as a part count next to the bar (#7100).
    expect(status?.textContent).toBe("failed after 2 tries");
    expect(status?.textContent).not.toContain("2/3");
    expect(query("transfer-retry")).not.toBeNull();
    expect(query("transfer-remove")).not.toBeNull();
  });

  it("says try, not tries, after a single attempt", () => {
    render(entry({ state: "failed", attempt: 1, maxAttempts: 3, speedBytesPerSec: null }));
    expect(query("transfer-row-status")?.textContent).toBe("failed after 1 try");
  });

  describe("failure reason (#6522)", () => {
    const failed = (overrides: Partial<TransferEntry> = {}) =>
      entry({
        state: "failed",
        percent: 62,
        error: "Connection reset by peer",
        attempt: 3,
        maxAttempts: 3,
        speedBytesPerSec: null,
        ...overrides,
      });

    it("shows the reason as visible text under the name, not only in a native title", () => {
      render(failed());
      const reason = query("transfer-row-reason");
      expect(reason?.textContent).toBe("Connection reset by peer.");
      expect(query("transfer-row")?.classList.contains("transfer-row--with-reason")).toBe(true);
      expect(container.querySelector("[title='Connection reset by peer']")).toBeNull();
      expect(query("transfer-row-status")?.hasAttribute("title")).toBe(false);
    });

    it("ties the reason to the row and to Retry with aria-describedby", () => {
      render(failed());
      const reason = query("transfer-row-reason")!;
      expect(reason.id).not.toBe("");
      expect(query("transfer-row")?.getAttribute("aria-describedby")).toBe(reason.id);
      expect(query("transfer-retry")?.getAttribute("aria-describedby")).toBe(reason.id);
    });

    it("is no tab stop when the reason fits", () => {
      render(failed());
      const reason = query("transfer-row-reason")!;
      expect(reason.hasAttribute("tabindex")).toBe(false);
    });

    it("becomes a tab stop once a resize cuts the reason, and stops being one when it fits", () => {
      const ro = installResizeObserverMock();
      try {
        render(failed());
        const reason = query("transfer-row-reason")!;
        expect(reason.hasAttribute("tabindex")).toBe(false);
        Object.defineProperty(reason, "scrollHeight", { configurable: true, value: 64 });
        Object.defineProperty(reason, "clientHeight", { configurable: true, value: 32 });
        ro.resize(120);
        expect(reason.tabIndex).toBe(0);
        act(() => reason.focus());
        expect(document.activeElement).toBe(reason);
        Object.defineProperty(reason, "scrollHeight", { configurable: true, value: 32 });
        ro.resize(400);
        expect(reason.hasAttribute("tabindex")).toBe(false);
      } finally {
        ro.restore();
      }
    });

    it("opens the shared tooltip with the whole text on focus when the reason is cut", () => {
      const long = `Permission denied on /srv/app/${"deep/".repeat(30)}config.yml`;
      const ro = installResizeObserverMock();
      try {
        render(failed({ error: long }));
        const reason = query("transfer-row-reason")!;
        Object.defineProperty(reason, "scrollHeight", { configurable: true, value: 64 });
        Object.defineProperty(reason, "clientHeight", { configurable: true, value: 32 });
        ro.resize(120);
        act(() => reason.focus());
        const tooltip = document.querySelector(".ui-tooltip__content");
        expect(tooltip?.textContent).toContain(long);
        expect(tooltip?.textContent).toContain("Retry won't help until the permissions allow it.");
      } finally {
        ro.restore();
      }
    });

    it("opens no tooltip when the reason fits", () => {
      render(failed());
      const reason = query("transfer-row-reason")!;
      act(() => reason.focus());
      expect(document.querySelector(".ui-tooltip__content")).toBeNull();
    });

    it("shows the reason in the compact row too, described the same way", () => {
      act(() => {
        root.render(
          <TooltipProvider>
            <TransferEntryRow
              entry={failed({ error: "No space left on device" })}
              compact
              {...handlers()}
            />
          </TooltipProvider>
        );
      });
      const reason = query("transfer-row-reason")!;
      const hint = query("transfer-row-hint")!;
      expect(reason.textContent).toBe("No space left on device.");
      expect(hint.textContent).toBe("Retry won't help until there is free space.");
      const ids = `${reason.id} ${hint.id}`;
      expect(query("transfer-row")?.getAttribute("aria-describedby")).toBe(ids);
      expect(query("transfer-retry")?.getAttribute("aria-describedby")).toBe(ids);
    });

    describe("retry hint on its own line (#6553)", () => {
      const long = `Permission denied on /srv/app/${"deep/".repeat(30)}config.yml`;

      it("renders the hint apart from the reason, so cutting the reason never hides it", () => {
        render(failed({ error: long }));
        const reason = query("transfer-row-reason")!;
        const hint = query("transfer-row-hint")!;
        expect(reason.textContent).toBe(`${long}.`);
        expect(reason.textContent).not.toContain("Retry won't help");
        expect(hint.textContent).toBe("Retry won't help until the permissions allow it.");
        expect(reason.contains(hint)).toBe(false);
        expect(query("transfer-row-failure")?.contains(hint)).toBe(true);
      });

      it("keeps the hint visible and no tab stop while the reason is cut", () => {
        const ro = installResizeObserverMock();
        try {
          render(failed({ error: long }));
          const reason = query("transfer-row-reason")!;
          Object.defineProperty(reason, "scrollHeight", { configurable: true, value: 64 });
          Object.defineProperty(reason, "clientHeight", { configurable: true, value: 32 });
          ro.resize(120);
          expect(reason.tabIndex).toBe(0);
          const hint = query("transfer-row-hint")!;
          expect(hint.hasAttribute("tabindex")).toBe(false);
          expect(hint.textContent).toBe("Retry won't help until the permissions allow it.");
        } finally {
          ro.restore();
        }
      });

      it("describes the row and Retry with both the reason and the hint", () => {
        render(failed({ error: "Permission denied" }));
        const ids = `${query("transfer-row-reason")!.id} ${query("transfer-row-hint")!.id}`;
        expect(query("transfer-row")?.getAttribute("aria-describedby")).toBe(ids);
        expect(query("transfer-retry")?.getAttribute("aria-describedby")).toBe(ids);
      });

      it("shows no hint when Retry may help", () => {
        render(failed());
        expect(query("transfer-row-reason")).not.toBeNull();
        expect(query("transfer-row-hint")).toBeNull();
      });

      it("never clamps or truncates the hint, and styles it with tokens", () => {
        const css = readFileSync(
          join(dirname(fileURLToPath(import.meta.url)), "TransferQueue.css"),
          "utf8"
        );
        const rule = css.match(/\.transfer-row__hint\s*\{([^}]*)\}/);
        expect(rule).not.toBeNull();
        expect(rule?.[1]).not.toMatch(/line-clamp|nowrap|overflow:\s*hidden|ellipsis/);
        expect(rule?.[1]).toContain("var(--font-size-xs)");
      });
    });

    it("shows no reason line for a failed row without an error or for other states", () => {
      render(failed({ error: undefined }));
      expect(query("transfer-row-reason")).toBeNull();
      expect(query("transfer-row")?.hasAttribute("aria-describedby")).toBe(false);
      expect(query("transfer-retry")?.hasAttribute("aria-describedby")).toBe(false);
      render(entry({ state: "cancelled", percent: 10 }));
      expect(query("transfer-row-reason")).toBeNull();
    });

    it("hints that Retry won't help only for causes that do not go away", () => {
      expect(permanentFailureHint("Permission denied")).toMatch(/permissions/);
      expect(permanentFailureHint("EACCES: access denied")).toMatch(/permissions/);
      expect(permanentFailureHint("No space left on device")).toMatch(/free space/);
      expect(permanentFailureHint("No such file or directory")).toMatch(/path exists/);
      expect(permanentFailureHint("Connection reset by peer")).toBeNull();
      expect(permanentFailureHint("Operation timed out")).toBeNull();
    });

    describe("typed reason (#9130)", () => {
      const raw =
        "Permission denied (os error 13) while opening /Users/visual/Library/Mobile Documents/" +
        `${"deep/".repeat(20)}quarterly-report-final.pdf for writing on this computer`;

      it("words a typed cause like the file browser, naming the end that failed", () => {
        render(failed({ error: raw, errorCode: "permission_denied", errorSide: "local" }));
        const reason = query("transfer-row-reason")!;
        expect(reason.textContent).toBe(
          "Couldn't save \u201creport.pdf\u201d on this computer: you don't have permission."
        );
        expect(reason.textContent).not.toContain("os error 13");
        expect(reason.textContent).not.toContain("/Users/visual");
        expect(query("transfer-row-hint")?.textContent).toBe(
          "Retry won't help until the permissions allow it."
        );
      });

      it("keeps the engine's words in the tooltip, reachable even when the line fits", () => {
        render(failed({ error: raw, errorCode: "permission_denied", errorSide: "local" }));
        const reason = query("transfer-row-reason")!;
        expect(reason.tabIndex).toBe(0);
        act(() => reason.focus());
        const tooltip = document.querySelector(".ui-tooltip__content");
        expect(tooltip?.textContent).toContain(raw);
        expect(tooltip?.textContent).toContain("you don't have permission");
      });

      it("names the server for a full disk on the far end", () => {
        render(
          failed({
            direction: "upload",
            error: "SSH error: transfer write failed: Failure",
            errorCode: "disk_full",
            errorSide: "remote",
          }),
          handlers(),
          "Build Box"
        );
        expect(query("transfer-row-reason")?.textContent).toBe(
          "Couldn't save \u201creport.pdf\u201d on Build Box: the disk is full."
        );
        expect(query("transfer-row-hint")?.textContent).toBe(
          "Retry won't help until there is free space."
        );
      });

      it("lets the typed cause decide the hint over the text", () => {
        // The text says "not found", but the cause is a lost connection: Retry may help.
        render(
          failed({
            error: "read failed: host not found",
            errorCode: "connection_lost",
            errorSide: "remote",
          })
        );
        expect(query("transfer-row-hint")).toBeNull();
        expect(query("transfer-row-reason")?.textContent).toBe(
          "Couldn't read \u201creport.pdf\u201d on the server: the connection was lost."
        );
      });

      it("falls back to the engine's words and the text hint for a row with no code", () => {
        render(failed({ error: "No space left on device" }));
        expect(query("transfer-row-reason")?.textContent).toBe("No space left on device.");
        expect(query("transfer-row-hint")?.textContent).toBe(
          "Retry won't help until there is free space."
        );
      });
    });

    it("builds a sentence from the error and keeps its own end punctuation", () => {
      expect(failureReasonText(failed({ error: "Host unreachable." }))).toBe("Host unreachable.");
      expect(failureReasonText(failed({ error: "   " }))).toBeNull();
      expect(failureReasonText(entry({ state: "paused", error: "Needs a password" }))).toBeNull();
    });

    it("cuts the reason at its end after two lines, in the error colour", () => {
      const css = readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "TransferQueue.css"),
        "utf8"
      );
      const rule = css.match(/\.transfer-row__reason\s*\{([^}]*)\}/);
      expect(rule?.[1]).toContain("line-clamp: 2");
      expect(rule?.[1]).toContain("var(--color-error)");
      expect(rule?.[1]).not.toContain("nowrap");
    });
  });

  it("cancelled state shows a cancelled status and Retry + Remove", () => {
    render(entry({ state: "cancelled", speedBytesPerSec: null }));
    expect(query("transfer-row-status")?.textContent?.toLowerCase()).toContain("cancelled");
    // #8393: the stop square, in the status's neutral tone, never the failure octagon.
    const glyph = query("transfer-row-cancelled-glyph");
    expect(glyph?.classList.contains("lucide-stop")).toBe(true);
    expect(glyph?.getAttribute("class")).not.toContain("ui-meaning-tone--failure");
    expect(query("transfer-row-failed-glyph")).toBeNull();
    expect(query("transfer-retry")).not.toBeNull();
    expect(query("transfer-remove")).not.toBeNull();
  });

  it("invokes the matching handler with the transfer id when a control is clicked", () => {
    const h = render(entry({ state: "active" }));
    act(() => {
      query("transfer-pause")?.click();
    });
    expect(h.onPause).toHaveBeenCalledWith("t1");

    act(() => {
      query("transfer-cancel")?.click();
    });
    expect(h.onCancel).toHaveBeenCalledWith("t1");
  });

  it("Remove on a terminal row invokes onRemove with the id", () => {
    const h = render(entry({ state: "completed" }));
    act(() => {
      query("transfer-remove")?.click();
    });
    expect(h.onRemove).toHaveBeenCalledWith("t1");
  });

  // #3304: every queued transfer (SFTP included) supports pause, so an active
  // row always offers Pause alongside Cancel.
  it("shows Pause and Cancel for an active transfer", () => {
    render(entry({ state: "active" }));
    expect(query("transfer-pause")).not.toBeNull();
    expect(query("transfer-cancel")).not.toBeNull();
  });

  // #2905: the compact variant is the file-browser sidebar footer row —
  // one component, one data source, shared with the wide panel row.
  describe("compact variant", () => {
    function renderCompact(e: TransferEntry, h = handlers()) {
      act(() => {
        root.render(
          <TooltipProvider>
            <TransferEntryRow entry={e} compact {...h} />
          </TooltipProvider>
        );
      });
      return h;
    }

    it("marks the row compact and shows name, percent, and the same controls", () => {
      renderCompact(entry({ state: "active", percent: 78 }));
      expect(query("transfer-row")?.className).toContain("transfer-row--compact");
      expect(query("transfer-row-name")?.textContent).toContain("report.pdf");
      expect(container.textContent).toContain("78%");
      expect(query("transfer-cancel")).not.toBeNull();
    });

    it("shows transferred bytes for an indeterminate active transfer", () => {
      renderCompact(
        entry({ state: "active", percent: null, totalBytes: null, transferred: 45 * 1024 * 1024 })
      );
      const bytes = query("transfer-row-bytes");
      expect(bytes?.textContent).toContain("45");
      expect(bytes?.textContent).toContain("MB");
    });

    it("retains a completed row with a done status and only a Remove control", () => {
      const h = renderCompact(entry({ state: "completed", percent: 100, transferred: 100 }));
      expect(query("transfer-row-status")?.textContent?.toLowerCase()).toContain("done");
      expect(query("transfer-cancel")).toBeNull();
      expect(query("transfer-remove")).not.toBeNull();
      act(() => query("transfer-remove")?.click());
      expect(h.onRemove).toHaveBeenCalledWith("t1");
    });

    it("names both ends of a download in the arrow's tooltip and keeps its layout (#10306)", () => {
      renderCompact(entry({ path: "/srv/report.pdf", localPath: "/Users/me/report.pdf" }));
      expect(query("transfer-row-path")).toBeNull();
      expect(tooltipOf(container.querySelector(".transfer-row__dir"))).toBe(
        "From /srv/report.pdf → To /Users/me/report.pdf"
      );
    });

    it("shows Pause + Cancel for an active transfer", () => {
      renderCompact(entry({ state: "active" }));
      expect(query("transfer-pause")).not.toBeNull();
      expect(query("transfer-cancel")).not.toBeNull();
    });
  });
  // #5625: the path column showed only a prefix every row shares. It now
  // shows the destination folder, truncated in the middle: the folder's own
  // name never shrinks, and the full path is on the tooltip.
  describe("path column", () => {
    it("shows the destination folder with its name kept and the full path on hover", () => {
      const full = "/Users/arne/work/git/termiHubDev/run/files-local/paste-here/copy-me.txt";
      render(entry({ name: "copy-me.txt", path: full }));
      const path = query("transfer-row-path");
      expect(tooltipOf(path)).toBe(full);
      expect(path?.querySelector(".transfer-row__path-head")?.textContent).toBe(
        "/Users/arne/work/git/termiHubDev/run/files-local"
      );
      expect(path?.querySelector(".transfer-row__path-tail")?.textContent).toBe("/paste-here");
      // The file name is its own column; the path cell does not repeat it.
      expect(path?.textContent).not.toContain("copy-me.txt");
    });

    it("shows a download's folder on this computer, not the server folder it comes from (#10306)", () => {
      act(() => {
        root.render(
          <TooltipProvider>
            <TransferEntryRow
              entry={entry({
                path: "/var/www/reports/report.pdf",
                localPath: "/Users/me/Downloads/report.pdf",
              })}
              host="deploy@build (SFTP)"
              {...handlers()}
            />
          </TooltipProvider>
        );
      });
      const path = query("transfer-row-path");
      expect(path?.textContent).toBe("/Users/me/Downloads");
      // This computer's glyph, as the file browser names this computer; no host.
      expect(path?.querySelector("[data-testid=transfer-row-local]")).not.toBeNull();
      expect(query("transfer-row-host")).toBeNull();
      // The tooltip names both ends.
      expect(tooltipOf(path)).toBe(
        "From deploy@build (SFTP) · /var/www/reports/report.pdf → To /Users/me/Downloads/report.pdf"
      );
    });

    it("keeps the local folder of a download saved under another name (#10306)", () => {
      render(
        entry({
          path: "/var/www/reports/report.pdf",
          localPath: "/Users/me/Downloads/report (1).pdf",
        })
      );
      expect(query("transfer-row-path")?.textContent).toBe("/Users/me/Downloads");
    });

    it("names the server in a download's tooltip even when the panel header names it (#10306)", () => {
      act(() => {
        root.render(
          <TooltipProvider>
            <TransferEntryRow
              entry={entry({ path: "/srv/report.pdf", localPath: "/Users/me/report.pdf" })}
              host="Build Box"
              hideHost
              {...handlers()}
            />
          </TooltipProvider>
        );
      });
      expect(tooltipOf(query("transfer-row-path"))).toBe(
        "From Build Box · /srv/report.pdf → To /Users/me/report.pdf"
      );
    });

    it("shows a folder download's local destination folder (#10306)", () => {
      act(() => {
        root.render(
          <TooltipProvider>
            <TransferEntryRow
              entry={entry({ name: "photos", path: "/Users/me/Downloads/photos" })}
              host="Build Box"
              folder={{
                status: "3 of 9 files",
                reason: null,
                leftover: null,
                expanded: false,
                onToggle: vi.fn(),
                filesId: "files-1",
              }}
              {...handlers()}
            />
          </TooltipProvider>
        );
      });
      const path = query("transfer-row-path");
      expect(path?.textContent).toBe("/Users/me/Downloads");
      expect(path?.querySelector("[data-testid=transfer-row-local]")).not.toBeNull();
      expect(query("transfer-row-host")).toBeNull();
      expect(tooltipOf(path)).toBe("From Build Box → To /Users/me/Downloads/photos");
    });

    it("keeps an upload's host and remote folder (#10306)", () => {
      act(() => {
        root.render(
          <TooltipProvider>
            <TransferEntryRow
              entry={entry({ direction: "upload", path: "/srv/data/report.pdf" })}
              host="Build Box"
              {...handlers()}
            />
          </TooltipProvider>
        );
      });
      const path = query("transfer-row-path");
      expect(path?.textContent).toBe("Build Box · /srv/data");
      expect(path?.querySelector("[data-testid=transfer-row-local]")).toBeNull();
    });

    it("splits Windows and root-level paths", () => {
      expect(splitTransferLocation("C:\\Users\\me\\Downloads\\a.txt", "a.txt")).toEqual({
        head: "C:\\Users\\me",
        tail: "\\Downloads",
      });
      expect(splitTransferLocation("/a.txt", "a.txt")).toEqual({ head: "", tail: "/" });
      expect(splitTransferLocation("/srv/data", "other.bin")).toEqual({
        head: "/srv",
        tail: "/data",
      });
    });
  });

  // #5625: file names use the UI font like the file list, not the
  // terminal's monospace font.
  it("sets file names in the UI font, not monospace", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "TransferQueue.css"),
      "utf8"
    );
    const rule = css.match(/\.transfer-row__name\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule?.[1]).not.toContain("--font-mono");
  });
});
