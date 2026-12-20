/**
 * An open tab row's status mark in the command palette (#7930) is named as
 * the tab strip names it (#8288): a crashed plugin's tab reads its crash
 * strip's heading, any other tab its status word.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import { PLUGIN_EXIT_HEADINGS } from "@/components/Terminal/pluginExitCopy";
import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";
import type { TabMark } from "@/utils/tabStatus";
import { OpenTabTrail } from "./OpenTabTrail";

let container: HTMLDivElement;
let root: Root;

const PLACE = { tab: { id: "p1" } } as unknown as OpenTabPlace;

function render(mark: TabMark) {
  act(() => {
    root.render(
      <TooltipProvider>
        <OpenTabTrail place={PLACE} mark={mark} text="" />
      </TooltipProvider>
    );
  });
  return container.querySelector('[data-testid="command-palette-tab-status-p1"]');
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("OpenTabTrail — the open tab's mark name (#8288)", () => {
  it.each(["crashed", "notResponding", "outOfMemory", "invalidData"] as const)(
    "names a %s plugin's tab by its crash strip's heading",
    (kind) => {
      const mark = render({ status: "failed", label: PLUGIN_EXIT_HEADINGS[kind] });
      expect(mark?.getAttribute("aria-label")).toBe(PLUGIN_EXIT_HEADINGS[kind]);
    }
  );

  it("names any other tab by its status word", () => {
    expect(render({ status: "failed" })?.getAttribute("aria-label")).toBe(STATUS_LABELS.failed);
  });
});
