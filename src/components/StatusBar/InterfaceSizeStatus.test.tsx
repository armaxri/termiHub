/**
 * While the interface size is not 100 % the status bar says so, and a click
 * resets it (#6754): "is it zoomed?" is answerable at a glance.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { InterfaceSizeStatus } from "./InterfaceSizeStatus";

let container: HTMLDivElement;
let root: Root;

const chip = () =>
  container.querySelector<HTMLButtonElement>('[data-testid="interface-size-status"]');

beforeEach(() => {
  useAppStore.setState({ zoomLevel: 1 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <TooltipProvider delayDuration={0}>
        <InterfaceSizeStatus />
      </TooltipProvider>
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState({ zoomLevel: 1 });
});

describe("InterfaceSizeStatus", () => {
  it("is hidden at 100 %", () => {
    expect(chip()).toBeNull();
  });

  it("shows the level while the interface is resized", () => {
    act(() => useAppStore.getState().zoomIn());
    expect(chip()?.textContent).toBe("Interface 110 %");
    act(() => useAppStore.setState({ zoomLevel: 0.75 }));
    expect(chip()?.textContent).toBe("Interface 75 %");
  });

  it("names what a click does", () => {
    act(() => useAppStore.setState({ zoomLevel: 1.2 }));
    expect(chip()?.getAttribute("aria-label")).toMatch(/^Interface size 120 %\. Reset to 100 %/);
  });

  it("resets to 100 % on click and disappears", () => {
    act(() => useAppStore.setState({ zoomLevel: 1.5 }));
    act(() => chip()!.click());
    expect(useAppStore.getState().zoomLevel).toBe(1);
    expect(chip()).toBeNull();
  });
});
