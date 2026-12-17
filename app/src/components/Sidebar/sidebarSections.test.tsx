import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  sectionOpen,
  useSidebarSection,
  useSidebarSections,
  type SidebarSection,
} from "./sidebarSections";

let container: HTMLDivElement;
let root: Root;
let section: SidebarSection;

/** Exposes the hook's result to the test. */
function Probe({ id, open, context }: { id: string; open?: boolean; context?: string }) {
  section = useSidebarSection(id, open, context);
  return null;
}

beforeEach(() => {
  useSidebarSections.setState({ choices: {} });
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

describe("the one sidebar sections store (#7904)", () => {
  it("shows the default until the user chooses", () => {
    expect(sectionOpen({}, "a", true)).toBe(true);
    expect(sectionOpen({}, "a", false)).toBe(false);
  });

  it("keeps a choice across remounts", () => {
    act(() => root.render(<Probe id="connections.saved" />));
    act(() => section.toggle());
    expect(section.open).toBe(false);
    act(() => root.render(<></>));
    act(() => root.render(<Probe id="connections.saved" />));
    expect(section.open).toBe(false);
  });

  it("drops a choice made in another context (#5010)", () => {
    const render = (empty: boolean) =>
      act(() =>
        root.render(
          <Probe
            id="connections.remoteAgents"
            open={!empty}
            context={empty ? "empty" : "populated"}
          />
        )
      );
    render(true);
    expect(section.open).toBe(false);
    act(() => section.toggle());
    expect(section.open).toBe(true);
    act(() => section.toggle());
    expect(section.open).toBe(false);
    // The first agent arrives: the populated default (open) applies again.
    render(false);
    expect(section.open).toBe(true);
  });
});
