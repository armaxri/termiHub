import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorLinkBanner } from "./EditorLinkBanner";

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

describe("EditorLinkBanner glyph (#8275)", () => {
  it.each(["reconnecting", "failed", "ended"] as const)(
    "draws the terminal's dropped-link icon while the link is %s, not the unplug",
    (link) => {
      act(() =>
        root.render(
          <EditorLinkBanner link={link} host="box" dirty={false} onSaveLocalCopy={() => {}} />
        )
      );
      const banner = container.querySelector("[data-testid='file-editor-link-banner']");
      expect(banner?.querySelector("svg.lucide-wifi-off")).not.toBeNull();
      expect(banner?.querySelector("svg.lucide-unplug")).toBeNull();
    }
  );
});
