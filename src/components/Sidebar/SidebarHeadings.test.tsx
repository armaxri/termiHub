/**
 * The sidebar's titles are headings (#6598): the view's title is an h2 inside
 * the complementary landmark, and each section header (Saved, Remote agents,
 * History, Schedules) is an h3 holding its disclosure button, so heading
 * navigation (VoiceOver rotor, NVDA `H`) can jump to "where am I". The test ids
 * and classes the harnesses key off stay where they were.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { checkA11y } from "@/test/axe";
import { withTooltip } from "@/test/tooltip";
import { SidebarGroupHeader } from "./SidebarGroupHeader";
import { SidebarSectionHeader } from "./SidebarSectionHeader";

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

describe("SidebarGroupHeader heading (#6598)", () => {
  for (const arrayActions of [false, true]) {
    it(`is an h3 around the toggle (${arrayActions ? "responsive" : "plain"} actions)`, () => {
      act(() =>
        root.render(
          withTooltip(
            <SidebarGroupHeader
              title="Saved"
              expanded
              onToggle={() => {}}
              actions={
                arrayActions
                  ? [{ id: "new", label: "New", icon: null, onClick: () => {} }]
                  : undefined
              }
              hint="Connections saved on this computer"
              headerTestId="sidebar-group-header-connections"
              toggleTestId="connection-list-group-toggle"
            />
          )
        )
      );
      const heading = container.querySelector("h3");
      expect(heading?.textContent).toContain("Saved");
      const toggle = heading?.querySelector('[data-testid="connection-list-group-toggle"]');
      expect(toggle?.tagName).toBe("BUTTON");
      expect(toggle?.getAttribute("aria-expanded")).toBe("true");
      expect(
        container.querySelector('[data-testid="sidebar-group-header-connections"]')
      ).not.toBeNull();
    });
  }

  it("has no axe violations", async () => {
    act(() =>
      root.render(
        <aside aria-label="Connections">
          <h2>Connections</h2>
          <SidebarGroupHeader title="Saved" expanded={false} onToggle={() => {}} />
        </aside>
      )
    );
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});

describe("SidebarSectionHeader heading (#6598)", () => {
  it("is an h3 around a plain title", () => {
    act(() => root.render(<SidebarSectionHeader title="History" />));
    const heading = container.querySelector("h3");
    expect(heading?.textContent).toContain("History");
    expect(heading?.querySelector(".sidebar-section-header__title")).not.toBeNull();
  });

  it("is an h3 around a collapsible title's button, with the actions outside it", () => {
    act(() =>
      root.render(
        <SidebarSectionHeader
          title="Schedules"
          collapse={{ expanded: true, onToggle: () => {}, controls: "list", testId: "toggle" }}
          actions={<button type="button">Add</button>}
        />
      )
    );
    const heading = container.querySelector("h3")!;
    expect(heading.querySelector('[data-testid="toggle"]')?.tagName).toBe("BUTTON");
    expect(heading.textContent).not.toContain("Add");
    expect(container.querySelector(".sidebar-section-header__actions")?.textContent).toBe("Add");
  });

  it("has no axe violations", async () => {
    act(() =>
      root.render(
        <aside aria-label="Automations">
          <h2>Automations</h2>
          <SidebarSectionHeader
            title="Schedules"
            collapse={{ expanded: false, onToggle: () => {}, controls: "list" }}
          />
        </aside>
      )
    );
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
