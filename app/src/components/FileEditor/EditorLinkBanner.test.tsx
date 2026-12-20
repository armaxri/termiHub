import { vi } from "vitest";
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

describe("EditorLinkBanner Reconnect (#8314)", () => {
  it.each(["failed", "ended"] as const)("offers Reconnect while the link is %s", (link) => {
    const onReconnect = vi.fn();
    act(() =>
      root.render(
        <EditorLinkBanner
          link={link}
          host="box"
          dirty
          onSaveLocalCopy={() => {}}
          onReconnect={onReconnect}
        />
      )
    );
    const btn = container.querySelector<HTMLButtonElement>(
      "[data-testid='file-editor-link-reconnect']"
    );
    expect(btn?.textContent).toBe("Reconnect");
    act(() => btn?.click());
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it("offers none while reconnecting or without a session to reconnect", () => {
    act(() =>
      root.render(
        <EditorLinkBanner
          link="reconnecting"
          host="box"
          dirty={false}
          onSaveLocalCopy={() => {}}
          onReconnect={() => {}}
        />
      )
    );
    expect(container.querySelector("[data-testid='file-editor-link-reconnect']")).toBeNull();
    act(() =>
      root.render(
        <EditorLinkBanner link="ended" host="box" dirty={false} onSaveLocalCopy={() => {}} />
      )
    );
    expect(container.querySelector("[data-testid='file-editor-link-reconnect']")).toBeNull();
  });
});
