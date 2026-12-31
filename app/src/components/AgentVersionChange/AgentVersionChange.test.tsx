/**
 * The Installed → Available block both "Update agent on …" dialogs open with
 * (#9962): the confirm for a connected agent and the setup dialog in update
 * mode draw the same two lines.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentVersionChange } from "./AgentVersionChange";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement): void {
  act(() => {
    root.render(ui);
  });
}

function lines(): string[][] {
  return Array.from(container.querySelectorAll(".agent-version-change__line")).map((line) =>
    Array.from(line.children).map((c) => c.textContent ?? "")
  );
}

describe("AgentVersionChange (#9962)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names the installed and the available version, each prefixed with v", () => {
    render(<AgentVersionChange installedVersion="0.2.1" availableVersion="0.4.0" testId="vc" />);
    expect(container.querySelector('[data-testid="vc"]')).not.toBeNull();
    expect(lines()).toEqual([
      ["Installed", "v0.2.1"],
      ["Available", "v0.4.0"],
    ]);
  });

  it("says unknown for a version it does not know", () => {
    render(<AgentVersionChange installedVersion={null} availableVersion={null} testId="vc" />);
    expect(lines()).toEqual([
      ["Installed", "unknown"],
      ["Available", "unknown"],
    ]);
  });

  it("reads as a list of facts, label then value", () => {
    render(<AgentVersionChange installedVersion="0.2.1" availableVersion="0.4.0" testId="vc" />);
    const block = container.querySelector('[data-testid="vc"]')!;
    expect(block.tagName).toBe("DL");
    expect(block.querySelectorAll("dt")).toHaveLength(2);
    expect(block.querySelectorAll("dd")).toHaveLength(2);
  });
});
