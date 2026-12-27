import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { drainSonnerRemovalTimers } from "@/test/sonnerTimers";
import { toastConnectCanceled } from "@/utils/connectCanceledToast";
import { ToastProvider } from "./ToastProvider";
import { toast } from "./toast";

/**
 * The toast stack never overlaps and never repeats a canceled connect (#6693).
 *
 * sonner stacks toasts at the heights it measured when they mounted and does
 * not measure again when the stack's layout changes, so a toast that grew
 * (the stack undocked from a dialog, a compact toast came back full size) ran
 * into the next one. `toast.css` lays the stack out in normal flow instead.
 * jsdom has no layout, so the CSS contract is pinned by reading the rules, and
 * the markup it targets by rendering the real toaster.
 */

const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "toast.css"), "utf8");

/** The declarations of every top-level rule whose selector list includes `selector`. */
function declarationsOf(selector: string): string {
  const withoutComments = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g);
  return Array.from(rules)
    .filter(([, selectors]) => selectors.split(",").some((s) => s.trim() === selector))
    .map(([, , body]) => body)
    .join("\n");
}

describe("toast stack layout (#6693)", () => {
  it("lays the stack out as a flex column with the spacing-token gap", () => {
    const stack = declarationsOf("[data-sonner-toaster]");
    expect(stack).toMatch(/display:\s*flex/);
    expect(stack).toMatch(/flex-direction:\s*column/);
    expect(stack).toMatch(/gap:\s*var\(--spacing-sm\)/);
  });

  it("keeps the newest toast nearest the edge of a bottom-anchored stack", () => {
    expect(declarationsOf('[data-sonner-toaster][data-y-position="bottom"]')).toMatch(
      /flex-direction:\s*column-reverse/
    );
  });

  it("puts each toast in the flow, not at sonner's measured offset", () => {
    expect(declarationsOf("[data-sonner-toaster] [data-sonner-toast]")).toMatch(
      /position:\s*relative/
    );
    expect(
      declarationsOf(
        ':root [data-sonner-toaster] [data-sonner-toast][data-mounted="true"][data-expanded="true"]'
      )
    ).toMatch(/--y:\s*translateY\(0\)/);
  });

  it("gives a toast waiting past the visible limit no slot", () => {
    expect(
      declarationsOf('[data-sonner-toaster] [data-sonner-toast][data-visible="false"]')
    ).toMatch(/display:\s*none/);
  });

  it("shows a compact toast's description on its line instead of hiding it", () => {
    const description = declarationsOf(":root.th-toast-pinned .th-toast [data-description]");
    expect(description).not.toMatch(/clip-path/);
    expect(description).toMatch(/text-overflow:\s*ellipsis/);
    expect(declarationsOf(":root.th-toast-pinned .th-toast [data-content]")).toMatch(
      /flex-direction:\s*row/
    );
  });
});

/** The declarations of the top-level rules whose whole selector is `selector`, commas and all. */
function declarationsOfExact(selector: string): string[] {
  const withoutComments = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  return Array.from(withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    .filter(([, selectors]) => selectors.trim() === selector)
    .map(([, , body]) => body);
}

describe("the toast row under the stack takes no clicks it does not show (#9615)", () => {
  const HIDDEN_REVEAL = ".th-toast-region:not(:hover, :focus-within) .th-toast-more--reveal";

  it("hides the 'Dismiss all'-only row from hit testing, not only from sight", () => {
    const rules = declarationsOfExact(HIDDEN_REVEAL);
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules.filter((r) => /opacity:\s*0\b/.test(r))) {
      // `opacity: 0` alone leaves an invisible button over the page below.
      expect(rule).toMatch(/visibility:\s*hidden/);
    }
    expect(rules.join("\n")).toMatch(/visibility:\s*hidden/);
  });

  it("hides it after a delay that also holds when motion is reduced", () => {
    const rules = declarationsOfExact(HIDDEN_REVEAL);
    expect(rules.join("\n")).toMatch(/visibility 0s linear var\(--toast-reveal-hide-delay\)/);
    expect(rules.some((r) => /!important/.test(r))).toBe(true);
    expect(declarationsOf(":root")).toMatch(/--toast-reveal-hide-delay:\s*\d+ms/);
  });

  it("lets only the row's buttons take clicks, not the empty strip beside them", () => {
    expect(declarationsOf(".th-toast-more")).toMatch(/pointer-events:\s*none/);
    expect(declarationsOf(".th-toast-more > .ui-btn")).toMatch(/pointer-events:\s*auto/);
  });
});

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

afterAll(drainSonnerRemovalTimers);

describe("toast stack markup and dedupe (#6693)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<ToastProvider />));
  });

  afterEach(() => {
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("renders the toaster and toasts with the attributes toast.css targets", async () => {
    act(() => {
      toast.error("first");
      toast.error("second");
    });
    await waitFor(() => document.querySelectorAll("[data-sonner-toast]").length === 2);
    const stack = document.querySelector("[data-sonner-toaster]");
    expect(stack?.getAttribute("data-y-position")).toBe("bottom");
    for (const item of document.querySelectorAll("[data-sonner-toast]")) {
      expect(item.parentElement).toBe(stack);
      expect(item.hasAttribute("data-mounted")).toBe(true);
      expect(item.hasAttribute("data-expanded")).toBe(true);
      expect(item.hasAttribute("data-visible")).toBe(true);
    }
  });

  it("cancelling the same connect twice leaves one toast with one Retry", async () => {
    const retry = vi.fn();
    act(() => {
      toastConnectCanceled("prod-db", "prompt", { retry });
    });
    await waitFor(() => document.querySelector('[data-testid="connect-canceled-toast"]') !== null);
    act(() => {
      toastConnectCanceled("prod-db", "prompt", { retry });
    });
    await tick(100);
    expect(document.querySelectorAll('[data-testid="connect-canceled-toast"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="connect-canceled-retry"]')).toHaveLength(1);
  });

  it("cancelling two different connects leaves one toast naming the latest (#8058)", async () => {
    act(() => {
      toastConnectCanceled("prod-db", "unlock", { retry: vi.fn(), typePasswordInstead: vi.fn() });
    });
    await waitFor(() => document.querySelector('[data-testid="connect-canceled-toast"]') !== null);
    act(() => {
      toastConnectCanceled("web-1", "unlock", { retry: vi.fn(), typePasswordInstead: vi.fn() });
    });
    await tick(100);
    const shown = document.querySelectorAll('[data-testid="connect-canceled-toast"]');
    expect(shown).toHaveLength(1);
    expect(shown[0].textContent).toContain("Connect to “web-1” canceled.");
    expect(document.querySelectorAll('[data-testid="connect-canceled-retry"]')).toHaveLength(1);
  });

  it("a real connect failure still shows beside a cancel toast (#8058)", async () => {
    act(() => {
      toastConnectCanceled("prod-db", "prompt", { retry: vi.fn() });
      toast.error("Could not connect to “web-1”");
    });
    await waitFor(() => document.querySelectorAll("[data-sonner-toast]").length === 2);
    expect(document.querySelectorAll('[data-testid="connect-canceled-toast"]')).toHaveLength(1);
  });
});
