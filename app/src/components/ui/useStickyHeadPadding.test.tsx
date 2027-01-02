import { afterEach, describe, expect, it } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import {
  STICKY_HEAD_HEIGHT_VAR,
  STICKY_HEAD_SCROLL_CLASS,
  scrollParent,
  stickyHeadReach,
  useStickyHeadPadding,
} from "./useStickyHeadPadding";

const here = dirname(fileURLToPath(import.meta.url));
const source = (path: string) => readFileSync(join(here, "..", path), "utf8");

/** A scroller with a pinned header, as the three places lay it out. */
function Scroller({ headTop = "0px", padding = "0px" }: { headTop?: string; padding?: string }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useStickyHeadPadding(host, ".head");
  return (
    <div data-testid="scroller" style={{ overflowY: "auto", paddingTop: padding }}>
      <div ref={setHost}>
        <div className="head" style={{ position: "sticky", top: headTop }} />
      </div>
    </div>
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

/** Mounts a scroller; returns it and an unmount. */
function mount(props: { headTop?: string; padding?: string }) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Scroller {...props} />));
  const scroller = container.querySelector<HTMLElement>('[data-testid="scroller"]')!;
  return {
    scroller,
    unmount: () => {
      act(() => root?.unmount());
      root = null;
    },
  };
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("useStickyHeadPadding (#10273)", () => {
  it("gives the header's scroller the class and the header's reach", () => {
    const { scroller, unmount } = mount({ headTop: "4px", padding: "8px" });
    expect(scroller.classList.contains(STICKY_HEAD_SCROLL_CLASS)).toBe(true);
    // jsdom lays nothing out: the header is 0 px tall, pinned 4 px below the 8 px padding.
    expect(scroller.style.getPropertyValue(STICKY_HEAD_HEIGHT_VAR)).toBe("12px");
    unmount();
    expect(scroller.classList.contains(STICKY_HEAD_SCROLL_CLASS)).toBe(false);
    expect(scroller.style.getPropertyValue(STICKY_HEAD_HEIGHT_VAR)).toBe("");
  });

  it("does not count a negative sticky top that only cancels the padding", () => {
    const { scroller } = mount({ headTop: "-16px", padding: "16px" });
    expect(scroller.style.getPropertyValue(STICKY_HEAD_HEIGHT_VAR)).toBe("0px");
  });

  it("finds the nearest vertically scrolling ancestor", () => {
    const outer = document.createElement("div");
    outer.style.overflowY = "scroll";
    const inner = document.createElement("div");
    const head = document.createElement("div");
    inner.appendChild(head);
    outer.appendChild(inner);
    document.body.appendChild(outer);
    expect(scrollParent(head)).toBe(outer);
    expect(stickyHeadReach(head, outer)).toBe(0);
    outer.remove();
  });

  it("ui.css turns the header's reach into the top scroll padding", () => {
    const ui = source("ui/ui.css");
    expect(ui).toMatch(/:where\(\.ui-scroll--sticky-head\)\s*\{\s*--sticky-head-height:\s*0px;/);
    expect(ui).toMatch(
      /\.ui-scroll--sticky-head\s*\{\s*scroll-padding-top:\s*calc\(var\(--sticky-head-height\)/
    );
  });

  it.each([
    ["Settings/KeyboardSettings.tsx", "useStickyHeadPadding(searchBar)"],
    ["WorkspaceEditor/ConnectionPicker.tsx", ".connection-picker__search"],
    ["AutomationSidebar/HistorySection.tsx", ".automation-history__row"],
  ])("%s keeps focus clear of its pinned header", (file, head) => {
    const code = source(file);
    expect(code).toContain("useStickyHeadPadding(");
    expect(code).toContain(head);
  });
});
