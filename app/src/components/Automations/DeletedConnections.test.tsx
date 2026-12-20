import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DeletedConnections } from "./DeletedConnections";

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

describe("DeletedConnections glyph (#8275)", () => {
  it("draws a deleted connection as the broken link, not Disconnect's unplug", () => {
    act(() =>
      root.render(<DeletedConnections ids={["gone-1"]} onRemove={() => {}} testIdPrefix="t" />)
    );
    const row = container.querySelector("[data-testid='t-deleted-0']");
    expect(row?.querySelector("svg.lucide-link-2-off")).not.toBeNull();
    expect(row?.querySelector("svg.lucide-unplug")).toBeNull();
  });
});
