import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Puzzle } from "lucide-react";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { actionTitle } from "@/services/actionLabel";
import {
  SidebarEmptyState,
  SidebarPrimaryElsewhere,
  useSidebarFirstStepVariant,
} from "./SidebarEmptyState";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const q = (selector: string) => container.querySelector<HTMLElement>(selector);

describe("SidebarEmptyState (#6579)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders a link-styled way in under the buttons (#6578)", () => {
    const onLink = vi.fn();
    render(
      <SidebarEmptyState
        icon={Puzzle}
        title="No plugins yet"
        purpose="Plugins add connection types and tools."
        primaryAction={{ label: "Browse plugins", onClick: vi.fn(), testId: "p" }}
        link={{ label: "Learn more…", onClick: onLink, testId: "l" }}
      />
    );
    const link = q('[data-testid="l"]')!;
    expect(link.classList.contains("ui-btn--ghost")).toBe(true);
    // The link comes after the button.
    expect(q('[data-testid="p"]')!.compareDocumentPosition(link)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    act(() => link.click());
    expect(onLink).toHaveBeenCalledTimes(1);
  });

  it("renders icon, title, purpose and one primary plus one secondary button", () => {
    const primary = vi.fn();
    const secondary = vi.fn();
    render(
      <SidebarEmptyState
        icon={Puzzle}
        title="No plugins yet"
        purpose="Plugins add connection types and tools."
        primaryAction={{ label: "Browse plugins", onClick: primary, testId: "p" }}
        secondaryAction={{ label: "Install from file", onClick: secondary, testId: "s" }}
        data-testid="empty"
      />
    );
    const empty = q('[data-testid="empty"]')!;
    expect(empty.classList.contains("ui-empty--sidebar")).toBe(true);
    // A persistent call to action, not a live region.
    expect(empty.getAttribute("role")).toBeNull();
    expect(empty.querySelector(".ui-empty__icon svg")).not.toBeNull();
    expect(empty.querySelector(".ui-empty__title")?.textContent).toBe("No plugins yet");
    expect(empty.querySelector(".ui-empty__description")?.textContent).toBe(
      "Plugins add connection types and tools."
    );
    const p = q('[data-testid="p"]')!;
    const s = q('[data-testid="s"]')!;
    expect(p.classList.contains("ui-btn--primary")).toBe(true);
    expect(s.classList.contains("ui-btn--secondary")).toBe(true);
    act(() => p.click());
    act(() => s.click());
    expect(primary).toHaveBeenCalledTimes(1);
    expect(secondary).toHaveBeenCalledTimes(1);
  });

  it("drops the icon in the compact sub-section form and keeps the rest", () => {
    render(
      <SidebarEmptyState
        compact
        icon={Puzzle}
        title="No monitors yet"
        purpose="A monitor checks a web address."
        primaryAction={{ label: "New monitor", onClick: vi.fn(), testId: "p" }}
        data-testid="empty"
      />
    );
    const empty = q('[data-testid="empty"]')!;
    expect(empty.classList.contains("ui-empty--sidebar")).toBe(true);
    expect(empty.classList.contains("ui-empty--sidebar-compact")).toBe(true);
    expect(empty.querySelector(".ui-empty__icon")).toBeNull();
    expect(empty.querySelector(".ui-empty__title")?.textContent).toBe("No monitors yet");
    expect(q('[data-testid="p"]')?.classList.contains("ui-btn--primary")).toBe(true);
  });

  it("keeps an off first step reachable and says why (#9739)", () => {
    const onClick = vi.fn();
    render(
      withTooltip(
        <SidebarEmptyState
          compact
          icon={Puzzle}
          title="No saved devices yet"
          purpose="Save a device to wake it later."
          primaryAction={{
            label: "Save current",
            onClick,
            disabledReason: "Enter a valid MAC address first",
            testId: "p",
          }}
        />
      )
    );
    const button = q('[data-testid="p"]') as HTMLButtonElement;
    // Off with a reason: aria-disabled, still in the tab order, described by its reason.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const describedBy = button.getAttribute("aria-describedby") ?? "";
    const reason = describedBy
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(reason).toContain("Enter a valid MAC address first");
    act(() => button.click());
    expect(onClick).not.toHaveBeenCalled();
  });

  it("shows the choices in place of the buttons for a pick-a-kind area", () => {
    render(
      <SidebarEmptyState
        icon={Puzzle}
        title="No services yet"
        purpose="A service lets you use something through a server."
        choices={<div data-testid="choices">kinds</div>}
        data-testid="empty"
      />
    );
    expect(q('[data-testid="empty"] .ui-empty__actions [data-testid="choices"]')).not.toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("renders no action row without actions", () => {
    render(<SidebarEmptyState icon={Puzzle} title="No things yet" purpose="Things do stuff." />);
    expect(q(".ui-empty__actions")).toBeNull();
  });

  describe("one primary on screen (#9989)", () => {
    const area = (
      <SidebarEmptyState
        icon={Puzzle}
        title="No plugins yet"
        purpose="Plugins add connection types and tools."
        primaryAction={{ label: "Browse plugins", onClick: vi.fn(), testId: "p" }}
        secondaryAction={{ label: "Install from file", onClick: vi.fn(), testId: "s" }}
      />
    );

    it("shows the first step as secondary while the window shows its own primary", () => {
      render(<SidebarPrimaryElsewhere when>{area}</SidebarPrimaryElsewhere>);
      expect(q('[data-testid="p"]')!.classList.contains("ui-btn--secondary")).toBe(true);
      expect(container.querySelectorAll(".ui-btn--primary")).toHaveLength(0);
      // The other way to start stays secondary, after the first step.
      expect(q('[data-testid="s"]')!.classList.contains("ui-btn--secondary")).toBe(true);
    });

    it("keeps the primary when nothing else on screen holds one", () => {
      render(<SidebarPrimaryElsewhere when={false}>{area}</SidebarPrimaryElsewhere>);
      expect(q('[data-testid="p"]')!.classList.contains("ui-btn--primary")).toBe(true);
    });

    it("an inner area with a first-use card demotes a group below it, never undoes an outer one", () => {
      const group = (
        <SidebarEmptyState
          compact
          icon={Puzzle}
          title="No schedules yet"
          purpose="A schedule runs an automation."
          primaryAction={{ label: "New schedule", onClick: vi.fn(), testId: "g" }}
        />
      );
      render(<SidebarPrimaryElsewhere when>{group}</SidebarPrimaryElsewhere>);
      expect(q('[data-testid="g"]')!.classList.contains("ui-btn--secondary")).toBe(true);
      render(
        <SidebarPrimaryElsewhere when>
          <SidebarPrimaryElsewhere when={false}>{group}</SidebarPrimaryElsewhere>
        </SidebarPrimaryElsewhere>
      );
      expect(q('[data-testid="g"]')!.classList.contains("ui-btn--secondary")).toBe(true);
    });

    it("tells a pick-a-kind area's own buttons which variant its first step takes", () => {
      function FirstStep() {
        return <span data-testid="v">{useSidebarFirstStepVariant()}</span>;
      }
      render(<FirstStep />);
      expect(q('[data-testid="v"]')!.textContent).toBe("primary");
      render(
        <SidebarPrimaryElsewhere when>
          <FirstStep />
        </SidebarPrimaryElsewhere>
      );
      expect(q('[data-testid="v"]')!.textContent).toBe("secondary");
    });
  });

  describe("an action's bound key (#9792)", () => {
    afterEach(() => clearOverrides());

    function renderWithActions() {
      render(
        withTooltip(
          <SidebarEmptyState
            icon={Puzzle}
            title="No things yet"
            purpose="Things live here."
            primaryAction={{
              label: "Show connections",
              action: "show-view-connections",
              onClick: vi.fn(),
              testId: "p",
            }}
            secondaryAction={{
              label: "Show file browser",
              action: "show-view-files",
              onClick: vi.fn(),
              testId: "s",
            }}
            link={{ label: "Learn more…", onClick: vi.fn(), testId: "l" }}
          />
        )
      );
    }

    it("shows the key bound to each button's action in its tooltip", () => {
      setOverride("show-view-connections", { key: "k", ctrl: true, alt: true, shift: true });
      setOverride("show-view-files", { key: "j", ctrl: true, alt: true, shift: true });
      renderWithActions();
      expect(tooltipOf(q('[data-testid="p"]'))).toBe(actionTitle("show-view-connections"));
      expect(tooltipOf(q('[data-testid="s"]'))).toBe(actionTitle("show-view-files"));
      expect(actionTitle("show-view-connections")).not.toBe("Show connections");
      // A button without an action keeps no tooltip.
      expect(tooltipOf(q('[data-testid="l"]'))).toBeNull();
    });

    it("adds no tooltip while no key is bound", () => {
      renderWithActions();
      expect(tooltipOf(q('[data-testid="p"]'))).toBeNull();
      expect(tooltipOf(q('[data-testid="s"]'))).toBeNull();
    });
  });
});
