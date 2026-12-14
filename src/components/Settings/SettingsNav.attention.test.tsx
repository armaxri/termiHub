import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Settings, KeyRound, Puzzle, RefreshCw, type LucideIcon } from "lucide-react";
import { SettingsNav, type SettingsNavGroup } from "./SettingsNav";
import type { Attention } from "@/utils/attention";
import { checkA11y } from "@/test/axe";
import { TooltipProvider } from "@/components/ui/Tooltip";

type CatId = "general" | "security" | "plugins" | "updates";

const categories = [
  { id: "general", label: "General" },
  { id: "security", label: "Passwords" },
  { id: "plugins", label: "Plugins" },
  { id: "updates", label: "Updates" },
];

const iconMap: Record<CatId, LucideIcon> = {
  general: Settings,
  security: KeyRound,
  plugins: Puzzle,
  updates: RefreshCw,
};

const groups: SettingsNavGroup<CatId>[] = [
  { id: "basics", label: "Basics", categories: ["general", "plugins", "updates"] },
  { id: "security", label: "Security", categories: ["security"] },
];

const marks: Partial<Record<CatId, Attention>> = {
  security: { tone: "notice", label: "Keychain unavailable" },
  updates: { tone: "error", label: "Security update available" },
};

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(isCompact: boolean, attention = marks) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsNav<CatId>
          categories={categories}
          iconMap={iconMap}
          groups={groups}
          activeCategory="general"
          onCategoryChange={vi.fn()}
          isCompact={isCompact}
          attention={attention}
        />
      </TooltipProvider>
    );
  });
}

describe("SettingsNav attention dots (#7141)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("marks the pages that wait, in their tone, and names the mark", async () => {
    render(false);
    const passwordsDot = q("settings-nav-security-dot");
    expect(passwordsDot?.className).toContain("status-dot--notice");
    expect(passwordsDot?.getAttribute("aria-hidden")).toBe("true");
    expect(q("settings-nav-updates-dot")?.className).toContain("status-dot--error");
    expect(q("settings-nav-security")?.getAttribute("aria-label")).toBe(
      "Passwords, Keychain unavailable"
    );
    expect(q("settings-nav-security")?.dataset.attention).toBe("notice");
    // Unmarked pages keep their plain name and no dot.
    expect(q("settings-nav-plugins-dot")).toBeNull();
    expect(q("settings-nav-plugins")?.hasAttribute("aria-label")).toBe(false);
    await checkA11y(container);
  });

  it("marks the icons of the compact strip, whose names add the mark", () => {
    render(true);
    expect(q("settings-nav-updates-dot")).not.toBeNull();
    expect(q("settings-nav-updates")?.getAttribute("aria-label")).toBe(
      "Updates, Security update available"
    );
    expect(q("settings-nav-general")?.getAttribute("aria-label")).toBe("General");
  });

  it("says what the dot means in the tab's tooltip (settings-1, #7524)", () => {
    render(false);
    const tab = q("settings-nav-security")!;
    act(() => {
      tab.focus();
      tab.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    const tip = document.querySelector(".ui-tooltip__content");
    expect(tip?.textContent).toContain("Keychain unavailable");
  });

  it("adds the mark to the compact icon's tooltip", () => {
    render(true);
    const tab = q("settings-nav-updates")!;
    act(() => {
      tab.focus();
      tab.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    const tip = document.querySelector(".ui-tooltip__content");
    expect(tip?.textContent).toContain("Updates · Security update available");
  });

  it("gives an unmarked wide tab no tooltip", () => {
    render(false);
    const tab = q("settings-nav-plugins")!;
    act(() => {
      tab.focus();
      tab.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    expect(document.querySelector(".ui-tooltip__content")).toBeNull();
  });

  it("shows no dot when nothing waits", () => {
    render(false, {});
    expect(container.querySelector(".settings-nav__dot")).toBeNull();
  });
});
