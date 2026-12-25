/**
 * While the interface size is not 100 % the status bar says so (#6754): "is it
 * zoomed?" is answerable at a glance. A click opens a menu of sizes with the
 * current one ticked, Zoom in / out and Reset (#8716); it never resets alone.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { InterfaceSizeStatus } from "./InterfaceSizeStatus";
import { openMenu } from "@/test/automationRowMenu";

let container: HTMLDivElement;
let root: Root;

const chip = () =>
  container.querySelector<HTMLButtonElement>('[data-testid="interface-size-status"]');

const row = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;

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
    expect(chip()?.getAttribute("aria-label")).toBe(
      "Interface size 120 %. Click to change or reset it."
    );
  });

  it("opens a menu on click with the current size ticked, changing nothing (#8716)", () => {
    act(() => useAppStore.setState({ zoomLevel: 1.5 }));
    act(() => chip()!.click());
    openMenu("interface-size-status");
    expect(useAppStore.getState().zoomLevel).toBe(1.5);
    const menu = document.querySelector('[data-testid="interface-size-menu"]')!;
    const checked = menu.querySelector('[role="menuitemradio"][aria-checked="true"]');
    expect(checked?.textContent).toBe("150 %");
    expect(menu.textContent).toContain("Reset interface size");
    expect(menu.textContent).toContain("Increase interface size");
    expect(menu.textContent).toContain("Decrease interface size");
  });

  it("sets a size from the menu", () => {
    act(() => useAppStore.setState({ zoomLevel: 1.5 }));
    openMenu("interface-size-status");
    act(() => row("interface-size-125").click());
    expect(useAppStore.getState().zoomLevel).toBe(1.25);
    expect(chip()?.textContent).toBe("Interface 125 %");
  });

  it("zooms in and out from the menu", () => {
    act(() => useAppStore.setState({ zoomLevel: 1.1 }));
    openMenu("interface-size-status");
    act(() => row("interface-size-zoom-in").click());
    expect(useAppStore.getState().zoomLevel).toBe(1.21);
    openMenu("interface-size-status");
    act(() => row("interface-size-zoom-out").click());
    expect(useAppStore.getState().zoomLevel).toBe(1.1);
  });

  it("resets to 100 % from the menu and disappears", () => {
    act(() => useAppStore.setState({ zoomLevel: 1.5 }));
    openMenu("interface-size-status");
    act(() => row("interface-size-reset").click());
    expect(useAppStore.getState().zoomLevel).toBe(1);
    expect(chip()).toBeNull();
  });
});
