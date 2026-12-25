import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AppHeading, appHeadingText } from "./AppHeading";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const heading = () => container.querySelector<HTMLElement>("[data-testid=app-heading]")!;

describe("AppHeading — the window's one h1 (#8594)", () => {
  it("names the app and the active view in a visually hidden h1", () => {
    act(() => useAppStore.getState().setSidebarView("services"));
    act(() => root.render(<AppHeading />));
    expect(heading().tagName).toBe("H1");
    expect(heading().classList.contains("sr-only")).toBe(true);
    expect(heading().textContent).toBe("termiHub, Services");
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  });

  it("follows the active view", () => {
    act(() => root.render(<AppHeading />));
    act(() => useAppStore.getState().setSidebarView("workspaces"));
    expect(heading().textContent).toBe("termiHub, Workspaces");
  });

  it("names only the app while no sidebar view shows", () => {
    expect(appHeadingText(undefined)).toBe("termiHub");
    expect(appHeadingText("no-such-view")).toBe("termiHub");
    act(() => useAppStore.setState({ sidebarCollapsed: true }));
    act(() => root.render(<AppHeading />));
    expect(heading().textContent).toBe("termiHub");
  });
});
