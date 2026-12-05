/**
 * #6452: tab group chips that share a start keep the word they differ by, and
 * the strip is marked where chips run past its edge so the edge fades.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { TabGroupChips } from "./TabGroupChips";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <TabGroupChips />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("TabGroupChips — sibling-aware cuts and overflow (#6452)", () => {
  it("keeps the word chips sharing a start differ by in each tail", async () => {
    const prod = "Kubernetes exec for the Frankfurt production cluster";
    const staging = "Kubernetes exec for the Frankfurt staging cluster";
    act(() => {
      useAppStore.getState().addTabGroup(prod);
      useAppStore.getState().addTabGroup(staging);
    });
    await render();
    const tails = Array.from(
      container.querySelectorAll(".tab-group-chip__name .ui-truncate__tail")
    ).map((t) => t.textContent);
    expect(tails).toEqual(["production cluster", "staging cluster"]);
    // The whole name stays the chip's title and its text for screen readers.
    const chip = Array.from(container.querySelectorAll<HTMLElement>(".tab-group-chip")).find(
      (c) => c.title === prod
    );
    expect(chip?.querySelector(".tab-group-chip__name")?.textContent).toBe(prod);
  });

  it("marks no overflowing edge when the chips fit", async () => {
    act(() => {
      useAppStore.getState().addTabGroup("Ops");
    });
    await render();
    const strip = container.querySelector<HTMLElement>('[data-testid="tab-group-chips"]')!;
    expect(strip.hasAttribute("data-overflow-end")).toBe(false);
    expect(strip.hasAttribute("data-overflow-start")).toBe(false);
  });
});
