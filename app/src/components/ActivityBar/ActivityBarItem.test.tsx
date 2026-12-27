import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Settings } from "lucide-react";
import { ActivityBarItem } from "./ActivityBarItem";
import { TooltipProvider } from "@/components/ui";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(props: {
  label: string;
  isActive: boolean;
  onClick: () => void;
  view?: string;
  badge?: number;
  badgeLabel?: string;
  badgeTone?: "error" | "notice";
}) {
  act(() => {
    root.render(
      <TooltipProvider>
        <ActivityBarItem icon={Settings} {...props} />
      </TooltipProvider>
    );
  });
}

describe("ActivityBarItem", () => {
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

  it("derives an aria-label and a slugified test id from the label", () => {
    render({ label: "Open Connections", isActive: false, onClick: vi.fn() });
    const button = query("activity-bar-open-connections");
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe("Open Connections");
    // An icon (svg) is rendered inside the button.
    expect(button?.querySelector("svg")).not.toBeNull();
  });

  // #6829: monitors down show as a count on the Network tools icon.
  it("shows a badge with its count and says it in the name", () => {
    render({
      label: "Network tools",
      view: "network-tools",
      isActive: false,
      onClick: vi.fn(),
      badge: 2,
      badgeLabel: "2 monitors down",
    });
    expect(query("activity-bar-badge-network-tools")?.textContent).toBe("2");
    expect(query("activity-bar-network-tools")?.getAttribute("aria-label")).toBe(
      "Network tools, 2 monitors down"
    );
  });

  // #9495: a failed and a waiting count differ by shape, not by colour alone.
  it.each([
    ["error", "failure"],
    ["notice", "warning"],
  ] as const)("draws the %s badge with the %s glyph before its count", (tone, glyph) => {
    render({
      label: "Services",
      view: "services",
      isActive: false,
      onClick: vi.fn(),
      badge: 2,
      badgeTone: tone,
    });
    const badge = query("activity-bar-badge-services")!;
    expect(badge.textContent).toBe("2");
    const mark = badge.querySelector("svg.attention-mark")!;
    expect(mark.getAttribute("data-icon")).toBe(glyph);
    expect(mark.classList.contains("attention-mark--on-fill")).toBe(true);
    expect(badge.firstElementChild).toBe(mark);
  });

  it("shows no badge for a zero count", () => {
    render({
      label: "Network tools",
      view: "network-tools",
      isActive: false,
      onClick: vi.fn(),
      badge: 0,
    });
    expect(query("activity-bar-badge-network-tools")).toBeNull();
    expect(query("activity-bar-network-tools")?.getAttribute("aria-label")).toBe("Network tools");
  });

  it("marks the button active and shows the indicator only when isActive", () => {
    render({ label: "Files", isActive: true, onClick: vi.fn() });
    const button = query("activity-bar-files");
    expect(button?.className).toContain("activity-bar__item--active");
    expect(container.querySelector(".activity-bar__indicator")).not.toBeNull();
  });

  it("is not active and renders no indicator when isActive is false", () => {
    render({ label: "Files", isActive: false, onClick: vi.fn() });
    const button = query("activity-bar-files");
    expect(button?.className).not.toContain("activity-bar__item--active");
    expect(container.querySelector(".activity-bar__indicator")).toBeNull();
  });

  it("invokes onClick when the button is clicked", () => {
    const onClick = vi.fn();
    render({ label: "Settings", isActive: false, onClick });
    act(() => {
      query("activity-bar-settings")?.click();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("takes focus when clicked, so the ring never stays on the previous item (#7473)", () => {
    // WebKit does not focus a button on a pointer click: the item focused
    // before kept focus (and its ring) while another view became active.
    const previous = document.createElement("button");
    document.body.appendChild(previous);
    previous.focus();
    render({ label: "Connections", isActive: false, onClick: vi.fn() });
    act(() => {
      query("activity-bar-connections")?.click();
    });
    expect(document.activeElement).toBe(query("activity-bar-connections"));
    previous.remove();
  });

  it("marks only the active item as the current page (#6155)", () => {
    render({ label: "Files", isActive: true, onClick: vi.fn() });
    expect(query("activity-bar-files")?.getAttribute("aria-current")).toBe("page");
    // The active bar is decoration: hidden from assistive tech, never focusable.
    const bar = container.querySelector(".activity-bar__indicator");
    expect(bar?.getAttribute("aria-hidden")).toBe("true");
    expect(bar?.hasAttribute("tabindex")).toBe(false);
    render({ label: "Files", isActive: false, onClick: vi.fn() });
    expect(query("activity-bar-files")?.hasAttribute("aria-current")).toBe(false);
  });
});
