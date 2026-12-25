/**
 * The file browser's drop overlay names where a drop lands (#8801): the
 * current folder, and the host for a session, since a drop never goes into
 * the hovered row.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FileDropOverlayLabel } from "./FileBrowser";

let container: HTMLDivElement;
let root: Root;

function render(node: React.ReactNode): string {
  act(() => root.render(node));
  return container.textContent ?? "";
}

describe("FileDropOverlayLabel (#8801)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names the folder and the host of a session upload", () => {
    expect(
      render(<FileDropOverlayLabel mode="session" currentPath="/srv/releases" host="Build Box" />)
    ).toBe("Drop to upload to releases on Build Box");
  });

  it("names the folder alone when the session has no host label", () => {
    expect(
      render(<FileDropOverlayLabel mode="session" currentPath="/srv/releases" host={null} />)
    ).toBe("Drop to upload to releases");
  });

  it("names the local folder a drop copies to", () => {
    expect(
      render(<FileDropOverlayLabel mode="local" currentPath="C:\Users\me\Downloads" host={null} />)
    ).toBe("Drop to copy to Downloads");
  });

  it("shows a root folder by its path", () => {
    expect(render(<FileDropOverlayLabel mode="local" currentPath="/" host={null} />)).toBe(
      "Drop to copy to /"
    );
  });
});
