/**
 * The file browser's host line (#5623): whose filesystem is shown. A cut
 * name names itself in the shared tooltip, never a native title (#9874).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { FileBrowserHostLabel } from "./FileBrowserHostLabel";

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

describe("FileBrowserHostLabel", () => {
  it("names the host without a native title (#9874)", () => {
    const label = "ci@build.example.com (SFTP)";
    act(() => {
      root.render(withTooltip(<FileBrowserHostLabel host={{ kind: "remote", label }} />));
    });
    const host = container.querySelector('[data-testid="file-browser-host"]')!;
    expect(host.textContent).toBe(label);
    expect(container.querySelector("[title]")).toBeNull();
  });

  it("renders nothing for an unknown host", () => {
    act(() => {
      root.render(withTooltip(<FileBrowserHostLabel host={null} />));
    });
    expect(container.innerHTML).toBe("");
  });
});
