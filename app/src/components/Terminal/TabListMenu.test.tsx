import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import { TAB_LIST_FILTER_MIN_TABS, TabListMenu } from "./TabListMenu";
import { STATUS_LABELS } from "./Tab";

// The tab list behind an overflowing strip's "N more" button (#6393, #6410).

function makeTab(i: number): TerminalTab {
  return {
    id: `t${i}`,
    sessionId: `sess-${i}`,
    title: `Production replica ${i}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: "panel-1",
    isActive: i === 0,
  };
}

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

async function open(
  count: number,
  statusOf: (tab: TerminalTab) => TabStatus | undefined = () => "connected",
  hiddenIds?: string[],
  statusLabelOf?: (tab: TerminalTab) => string | undefined
) {
  const tabs = Array.from({ length: count }, (_, i) => makeTab(i));
  act(() => {
    root.render(
      <TooltipProvider>
        <TabListMenu
          tabs={tabs}
          activeTabId="t0"
          hiddenCount={hiddenIds?.length ?? count - 1}
          hiddenIds={hiddenIds}
          titleOf={(t) => t.title}
          statusOf={statusOf}
          statusLabelOf={statusLabelOf}
          onSelect={vi.fn()}
        />
      </TooltipProvider>
    );
  });
  const more = container.querySelector<HTMLElement>('[data-testid="tab-bar-more"]')!;
  await act(async () => {
    more.focus();
    more.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
}

const item = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="tab-bar-more-item-${id}"]`)!;
/** A row's text a sighted user sees: without visually hidden (sr-only) text. */
function visibleText(el: HTMLElement): string {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(".sr-only").forEach((n) => n.remove());
  return copy.textContent ?? "";
}

describe("TabListMenu (#6410)", () => {
  it("shows only the dot for a connected tab, and names every other state", async () => {
    await open(3, (t) => (t.id === "t1" ? "disconnected" : "connected"));
    expect(visibleText(item("t0"))).not.toContain("Connected");
    // Assistive tech still hears the state.
    expect(item("t0").textContent).toContain("Connected");
    expect(item("t0").querySelector(".tab__state-dot--connected")).not.toBeNull();
    expect(visibleText(item("t1"))).toContain("Session ended");
  });

  it("puts the tabs not in view first, under the button's count", async () => {
    await open(5, undefined, ["t3", "t4"]);
    const ids = Array.from(document.querySelectorAll('[data-testid^="tab-bar-more-item-"]')).map(
      (el) => el.getAttribute("data-testid")!.slice("tab-bar-more-item-".length)
    );
    expect(ids).toEqual(["t3", "t4", "t0", "t1", "t2"]);
    expect(document.querySelector('[data-testid="tab-bar-more-hidden-label"]')?.textContent).toBe(
      "2 more"
    );
  });

  it(`has no filter field below ${TAB_LIST_FILTER_MIN_TABS} tabs`, async () => {
    await open(TAB_LIST_FILTER_MIN_TABS - 1);
    expect(document.querySelector('[data-testid="tab-bar-more-filter"]')).toBeNull();
  });

  it(`filters a list of ${TAB_LIST_FILTER_MIN_TABS} tabs by title`, async () => {
    await open(TAB_LIST_FILTER_MIN_TABS);
    const filter = document.querySelector<HTMLInputElement>(
      '[data-testid="tab-bar-more-filter"] input, input[data-testid="tab-bar-more-filter"]'
    )!;
    expect(filter).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(filter, "replica 12");
      filter.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const shown = document.querySelectorAll('[data-testid^="tab-bar-more-item-"]');
    expect(Array.from(shown).map((el) => el.getAttribute("data-testid"))).toEqual([
      "tab-bar-more-item-t12",
    ]);
  });

  it("heads a filtered list with the number of matches not in view (#6443)", async () => {
    const hidden = Array.from({ length: 10 }, (_, i) => `t${i + 6}`);
    await open(TAB_LIST_FILTER_MIN_TABS + 1, undefined, hidden);
    const filter = document.querySelector<HTMLInputElement>(
      'input[data-testid="tab-bar-more-filter"], [data-testid="tab-bar-more-filter"] input'
    )!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      // "replica 1" matches t1 (in view) and t10…t15 (not in view).
      setter.call(filter, "replica 1");
      filter.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.querySelector('[data-testid="tab-bar-more-hidden-label"]')?.textContent).toBe(
      "Matches not in view (6)"
    );
  });

  it('keeps the button\'s count in its own element, for the narrow "+N" (#6443)', async () => {
    await open(5, undefined, ["t3", "t4"]);
    const more = container.querySelector<HTMLElement>('[data-testid="tab-bar-more"]')!;
    expect(more.querySelector(".tab-bar__more-count")?.textContent).toBe("2");
    expect(more.querySelector(".tab-bar__more-word")?.textContent).toBe(" more");
    expect(more.textContent).toContain("2 more");
    // "+2" or "2 more", it is named and titled the same (#6443).
    expect(more.getAttribute("aria-label")).toBe("2 more tabs");
    expect(more.getAttribute("data-tooltip")).toBe("2 more tabs");
  });

  it("names a service tab's state in the service's own words (#6784)", async () => {
    await open(
      3,
      (t) => (t.id === "t1" ? "failed" : t.id === "t2" ? "failed" : "connected"),
      undefined,
      (t) => (t.id === "t1" ? "Error" : undefined)
    );
    // A tunnel that failed reads "Error"; a terminal keeps its own words.
    expect(visibleText(item("t1"))).toContain("Error");
    expect(visibleText(item("t1"))).not.toContain(STATUS_LABELS.failed);
    expect(item("t1").querySelector(".tab__state-dot--failed")).not.toBeNull();
    expect(visibleText(item("t2"))).toContain(STATUS_LABELS.failed);
  });

  it("marks the button with the worst hidden state, the strip's own mark (#7935)", async () => {
    await open(
      6,
      (t) =>
        ({ t2: "exited", t3: "disconnected", t4: "connecting", t5: "connected" })[t.id] as
          | TabStatus
          | undefined,
      ["t2", "t3", "t4", "t5"]
    );
    const more = container.querySelector<HTMLElement>('[data-testid="tab-bar-more"]')!;
    const mark = more.querySelector<HTMLElement>('[data-testid="tab-bar-more-state"]')!;
    // The same element the tab draws: class, silhouette, decorative beside the name.
    expect(mark.className).toContain("tab__state-dot tab__state-dot--disconnected");
    expect(mark.querySelector("svg")).not.toBeNull();
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(more.getAttribute("aria-label")).toBe("4 more tabs, 1 ended, 1 exited, 1 connecting");
    expect(more.getAttribute("data-tooltip")).toBe(more.getAttribute("aria-label"));
  });

  it("has no mark while every hidden tab is healthy (#7935)", async () => {
    await open(5, undefined, ["t3", "t4"]);
    const more = container.querySelector<HTMLElement>('[data-testid="tab-bar-more"]')!;
    expect(more.querySelector('[data-testid="tab-bar-more-state"]')).toBeNull();
    expect(more.hasAttribute("data-state")).toBe(false);
  });

  it("draws each row's mark with the strip's mark, said once (#7935)", async () => {
    await open(3, (t) => (t.id === "t1" ? "failed" : "connected"), ["t1", "t2"]);
    const mark = item("t1").querySelector<HTMLElement>(".tab__state-dot--failed")!;
    // The words beside it name the state, so the mark is not announced too.
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(mark.hasAttribute("title")).toBe(false);
    expect(item("t1").textContent?.match(new RegExp(STATUS_LABELS.failed, "g"))?.length).toBe(1);
  });
});
