/**
 * #8040: the one pane notice. Its look is one implementation (icon slot,
 * heading line, body, actions, dismiss), so each state only passes content.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WifiOff } from "lucide-react";
import { PaneNotice, PANE_NOTICE_ICON_SIZE, type PaneNoticeProps } from "./PaneNotice";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { checkA11y } from "@/test/axe";
import { ICON_SIZE } from "./iconSize";

const here = dirname(fileURLToPath(import.meta.url));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(props: Partial<PaneNoticeProps> = {}) {
  act(() => {
    root.render(
      withTooltip(
        <PaneNotice
          tone="warning"
          icon={<WifiOff size={PANE_NOTICE_ICON_SIZE} />}
          heading="Reconnecting…"
          data-testid="notice"
          {...props}
        />
      )
    );
  });
  return container.querySelector<HTMLElement>("[data-testid='notice']")!;
}

const q = (sel: string) => container.querySelector<HTMLElement>(sel);

describe("PaneNotice (#8040)", () => {
  it("is a region named by its heading and described by its subheading", () => {
    const notice = render({ subheading: "Running programs are lost." });
    expect(notice.getAttribute("role")).toBe("region");
    const name = document.getElementById(notice.getAttribute("aria-labelledby")!);
    expect(name?.textContent).toBe("Reconnecting…");
    const description = document.getElementById(notice.getAttribute("aria-describedby")!);
    expect(description?.textContent).toBe("Running programs are lost.");
  });

  it("is pinned by default and joins a panel's flow when inline (#8338)", () => {
    expect(render().classList).not.toContain("ui-pane-notice--inline");
    const inline = render({ placement: "inline", tone: "error" });
    expect(inline.classList).toContain("ui-pane-notice--inline");
    expect(inline.classList).toContain("ui-pane-notice--error");
    const css = readFileSync(join(here, "PaneNotice.css"), "utf8");
    expect(css).toMatch(/\.ui-pane-notice--inline\s*\{[^}]*position:\s*static/);
  });

  it("puts the status on the heading's line, with a space between", () => {
    render({
      status: "Retrying in 3s · Attempt 2 of 10",
      statusProps: { "data-testid": "the-status" },
      statusTooltip: "After attempt 10, …",
      lineTestId: "the-line",
    });
    const line = q("[data-testid='the-line']");
    expect(line?.textContent).toBe("Reconnecting… Retrying in 3s · Attempt 2 of 10");
    // The shared tooltip (#9861), never a native title.
    expect(q("[data-testid='the-status']")?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(q("[data-testid='the-status']"))).toBe("After attempt 10, …");
    expect(q("[data-testid='the-status']")?.className).toBe("ui-pane-notice__status");
  });

  it.each(["neutral", "warning", "error"] as const)("paints the %s tone", (tone) => {
    const notice = render({ tone });
    expect(notice.className).toBe(`ui-pane-notice ui-pane-notice--${tone}`);
    // The icon follows the tone unless the notice names its own.
    expect(q(".ui-pane-notice__icon")?.classList).toContain(`ui-pane-notice__icon--${tone}`);
  });

  it("lets the icon take its own tone, hidden from assistive tech", () => {
    render({ tone: "neutral", iconTone: "success" });
    const slot = q(".ui-pane-notice__icon");
    expect(slot?.classList).toContain("ui-pane-notice__icon--success");
    expect(slot?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws every icon at one size", () => {
    expect(PANE_NOTICE_ICON_SIZE).toBe(ICON_SIZE.md);
    const css = readFileSync(join(here, "PaneNotice.css"), "utf8");
    const rule = css.match(/\.ui-pane-notice__icon > \*\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/width:\s*var\(--icon-md\)/);
    expect(rule).toMatch(/height:\s*var\(--icon-md\)/);
  });

  it("announces politely by default text, assertively when asked", () => {
    render({ announce: "polite", status: "Attempt 2 of 10", liveTestId: "live" });
    const live = q("[data-testid='live']");
    expect(live?.getAttribute("role")).toBe("status");
    expect(live?.textContent).toBe("Reconnecting… Attempt 2 of 10");

    render({ announce: "assertive", heading: "Connection failed", announcement: "Failed. Boom" });
    const alert = q("[data-testid='content-overlay-live']");
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toBe("Failed. Boom");
  });

  it("has no live region when it announces nothing", () => {
    render();
    expect(container.querySelectorAll("[role='status'], [role='alert']")).toHaveLength(0);
  });

  it("lays out the actions in one row, before the dismiss control", () => {
    const onDismiss = vi.fn();
    render({
      actions: (
        <>
          <button data-testid="primary">Retry now</button>
          <button data-testid="secondary">Stop reconnecting</button>
        </>
      ),
      onDismiss,
      dismissLabel: "Dismiss and view scrollback",
      dismissTestId: "dismiss",
    });
    const buttons = Array.from(container.querySelectorAll("button")).map(
      (b) => b.getAttribute("data-testid") ?? b.getAttribute("aria-label")
    );
    // Tab order: primary, secondary, then the "x".
    expect(buttons).toEqual(["primary", "secondary", "dismiss"]);
    expect(q("[data-testid='primary']")?.parentElement?.className).toBe("ui-pane-notice__actions");
  });

  it("dismisses from its 'x', a keyboard button with a name", () => {
    const onDismiss = vi.fn();
    render({ onDismiss, dismissLabel: "Dismiss setup notice", dismissTestId: "dismiss" });
    const x = q("[data-testid='dismiss']") as HTMLButtonElement;
    expect(x.tagName).toBe("BUTTON");
    expect(x.type).toBe("button");
    expect(x.getAttribute("aria-label")).toBe("Dismiss setup notice");
    // A native button: Tab reaches it and Enter / Space press it.
    expect(x.tabIndex).toBe(0);
    act(() => x.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("has no dismiss control when it cannot be dismissed", () => {
    render();
    expect(q(".ui-pane-notice__dismiss")).toBeNull();
  });

  it("focuses the primary action when asked, and only then", () => {
    render({ actions: <button data-testid="go">Reconnect</button> });
    expect(document.activeElement).not.toBe(q("[data-testid='go']"));
    render({
      actions: <button data-testid="go">Reconnect</button>,
      autoFocusPrimaryAction: true,
      announcement: "Session ended.",
    });
    expect(document.activeElement).toBe(q("[data-testid='go']"));
  });

  it("a body control marked data-primary-action wins focus over the first action", () => {
    render({
      actions: <button data-testid="retry">Retry</button>,
      autoFocusPrimaryAction: true,
      children: <input data-testid="password" data-primary-action />,
    });
    expect(document.activeElement).toBe(q("[data-testid='password']"));
  });

  it("is a toast keep-clear zone and carries its variant and cause", () => {
    const notice = render({ variant: "strip", cause: "server" });
    expect(notice.hasAttribute("data-toast-avoid")).toBe(true);
    expect(notice.dataset.variant).toBe("strip");
    expect(notice.dataset.cause).toBe("server");
  });

  it("has no axe violations", async () => {
    render({
      subheading: "Running programs are lost; input is paused: keys you press now are not sent.",
      announce: "polite",
      actions: <button>Retry now</button>,
      onDismiss: () => {},
    });
    expect(await checkA11y()).toHaveNoViolations();
  });
});
