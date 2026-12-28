import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { EditorFilePath, editorPathTailStart } from "./EditorFilePath";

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

function renderPath(path: string): HTMLElement {
  act(() => root.render(<EditorFilePath path={path} />));
  return container.querySelector("[data-testid='file-editor-filepath']") as HTMLElement;
}

describe("EditorFilePath (#8309)", () => {
  it.each([
    ["/etc/x.conf", "x.conf"],
    ["/etc/nginx/sites-available/build.example.com.conf", "build.example.com.conf"],
    ["C:\\Users\\me\\notes.txt", "notes.txt"],
    ["/x.conf", "x.conf"],
  ])("shows %s as it is, left to right, file name last", (path, name) => {
    const el = renderPath(path);
    expect(el.textContent).toBe(path);
    expect(el.textContent?.endsWith(name)).toBe(true);
    expect(el.textContent?.endsWith("/")).toBe(false);
    expect(el.getAttribute("dir")).toBe("ltr");
    // The path names itself through `CutName`, not a title of its own (#9873).
    expect(el.hasAttribute("title")).toBe(false);
  });

  it("names a long path in full in the shared tooltip once cut (#9873)", () => {
    const el = renderPath("/etc/nginx/sites-available/build.example.com.conf");
    expect(el.querySelector(".ui-truncate--middle[data-full-text-tooltip]")).not.toBeNull();
  });

  it("keeps the file name whole in the uncut tail", () => {
    const el = renderPath("/etc/nginx/sites-available/build.example.com.conf");
    expect(el.querySelector(".ui-truncate__head")?.textContent).toBe("/etc/nginx/sites-available");
    expect(el.querySelector(".ui-truncate__tail")?.textContent).toBe("/build.example.com.conf");
  });

  it("cuts at the separator before the file name", () => {
    expect(editorPathTailStart("/etc/x.conf")).toBe(4);
    expect(editorPathTailStart("C:\\a\\b.txt")).toBe(4);
    expect(editorPathTailStart("/x.conf")).toBeUndefined();
    expect(editorPathTailStart("/etc/")).toBeUndefined();
  });

  it("never draws the path right to left (the leading / moved to the end)", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "FileEditor.css"),
      "utf8"
    );
    expect(css).not.toMatch(/direction:\s*rtl/);
  });
});
