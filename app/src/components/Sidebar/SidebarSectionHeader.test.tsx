import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SidebarSectionHeader } from "./SidebarSectionHeader";
import { withTooltip } from "@/test/tooltip";
import { openMenu } from "@/test/automationRowMenu";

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

describe("SidebarSectionHeader — the shared section label (#6156)", () => {
  it("draws a plain title as the section label", () => {
    act(() => root.render(<SidebarSectionHeader title="History" />));
    const title = container.querySelector(".sidebar-section-header__title");
    expect(title?.textContent).toContain("History");
    expect(title?.classList.contains("ui-section-label")).toBe(true);
  });

  it("draws a collapsible title the same way", () => {
    act(() =>
      root.render(
        <SidebarSectionHeader
          title="Schedules"
          collapse={{ expanded: true, onToggle: () => {}, controls: "list" }}
        />
      )
    );
    const title = container.querySelector(".sidebar-section-header__toggle");
    expect(title?.classList.contains("ui-section-label")).toBe(true);
  });
});

describe("SidebarSectionHeader — the one section header (#7904)", () => {
  it("shows a count after the title", () => {
    act(() => root.render(<SidebarSectionHeader title="All automations" count={6} />));
    expect(container.querySelector(".sidebar-section-header__text")?.textContent).toBe(
      "All automations (6)"
    );
  });

  it("has one chevron that turns when open, and names its content only while shown", () => {
    const render = (expanded: boolean) =>
      act(() =>
        root.render(
          <SidebarSectionHeader
            title="Saved"
            collapse={{ expanded, onToggle: () => {}, controls: "saved", testId: "toggle" }}
          />
        )
      );
    render(false);
    const toggle = () => container.querySelector('[data-testid="toggle"]')!;
    const chevron = () => container.querySelector('[data-testid="toggle-chevron"]')!;
    expect(container.querySelectorAll("svg")).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().hasAttribute("aria-controls")).toBe(false);
    expect(chevron().classList.contains("sidebar-section-header__chevron--open")).toBe(false);
    render(true);
    expect(toggle().getAttribute("aria-controls")).toBe("saved");
    expect(chevron().classList.contains("sidebar-section-header__chevron--open")).toBe(true);
  });

  it("toggles on click", () => {
    let toggled = 0;
    act(() =>
      root.render(
        <SidebarSectionHeader
          title="Saved"
          collapse={{ expanded: true, onToggle: () => toggled++, controls: "s", testId: "t" }}
        />
      )
    );
    act(() => (container.querySelector('[data-testid="t"]') as HTMLElement).click());
    expect(toggled).toBe(1);
  });

  it("as a tree row it is the treeitem, and Space and the arrows open or close it", () => {
    const toggles: number[] = [];
    const expanded = true;
    const render = () =>
      act(() =>
        root.render(
          <div role="tree" aria-label="Services">
            <SidebarSectionHeader
              title="SSH tunnels"
              suffix={<span>1 of 2 running</span>}
              collapse={{
                expanded,
                onToggle: () => toggles.push(1),
                controls: "tunnels",
                testId: "group",
              }}
              treeItem={{ ref: () => {}, props: { role: "treeitem", tabIndex: 0 } }}
            />
          </div>
        )
      );
    render();
    const row = container.querySelector('[data-testid="group"]') as HTMLElement;
    expect(row.getAttribute("role")).toBe("treeitem");
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(row.querySelector("h3")).toBeNull();
    const key = (k: string) =>
      act(() => {
        row.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      });
    key("ArrowRight"); // already open: not a toggle
    key("ArrowLeft");
    key(" ");
    expect(toggles).toHaveLength(2);
  });
});

describe("SidebarSectionHeader — the section's own tools in one '…' (#8180)", () => {
  it("puts menuEntries in the header's one '…', with nothing inline", () => {
    let cleared = 0;
    act(() =>
      root.render(
        withTooltip(
          <SidebarSectionHeader
            title="History"
            actionsLabel="History actions"
            menuEntries={[
              {
                id: "clear",
                label: "Clear history…",
                icon: null,
                onSelect: () => cleared++,
                danger: true,
                testId: "clear",
              },
            ]}
            data-testid="history-header"
          />
        )
      )
    );
    const header = container.querySelector<HTMLElement>('[data-testid="history-header"]')!;
    const buttons = Array.from(header.querySelectorAll("button")).filter(
      (b) => !b.closest(".ui-toolbar__measure")
    );
    expect(buttons.map((b) => b.getAttribute("data-testid"))).toEqual(["history-header-overflow"]);
    expect(buttons[0].getAttribute("aria-label")).toBe("More history actions");
    expect(document.querySelector('[data-testid="clear"]')).toBeNull();
    openMenu("history-header-overflow");
    const item = document.querySelector<HTMLElement>('[data-testid="clear"]')!;
    expect(item.getAttribute("role")).toBe("menuitem");
    expect(item.className).toContain("ui-menu__item--danger");
    act(() => item.click());
    expect(cleared).toBe(1);
  });

  it("shows no '…' without entries", () => {
    act(() =>
      root.render(<SidebarSectionHeader title="History" menuEntries={[]} data-testid="h" />)
    );
    expect(container.querySelector('[data-testid="h-overflow"]')).toBeNull();
  });
});

describe("SidebarSectionHeader — no landmark (#8594)", () => {
  it("keeps its header out of the landmark list, with or without a tools menu", () => {
    act(() => root.render(<SidebarSectionHeader title="Saved" data-testid="plain" />));
    expect(container.querySelector("[data-testid=plain]")?.getAttribute("role")).toBe("none");
    act(() =>
      root.render(
        withTooltip(
          <SidebarSectionHeader
            title="History"
            data-testid="menu"
            menuEntries={[{ id: "clear", label: "Clear", onSelect: () => {} }]}
          />
        )
      )
    );
    expect(container.querySelector("[data-testid=menu]")?.getAttribute("role")).toBe("none");
  });
});
