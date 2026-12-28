import { vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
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
          withTooltip(
            <EditorLinkBanner link={link} host="box" dirty={false} onSaveLocalCopy={() => {}} />
          )
        )
      );
      const banner = container.querySelector("[data-testid='file-editor-link-banner']");
      expect(banner?.querySelector("svg.lucide-wifi-off")).not.toBeNull();
      expect(banner?.querySelector("svg.lucide-unplug")).toBeNull();
    }
  );
});

describe("EditorLinkBanner Reconnect (#8314)", () => {
  it.each([
    ["failed", "Connection failed", "Retry", "Retry the connection to save."],
    ["ended", "Session ended", "Reconnect", "Reconnect the session to save."],
  ] as const)(
    "takes the terminal's heading and verb while the link is %s (#9601)",
    (link, heading, verb, next) => {
      const onReconnect = vi.fn();
      act(() =>
        root.render(
          withTooltip(
            <EditorLinkBanner
              link={link}
              host="box"
              dirty={false}
              onSaveLocalCopy={() => {}}
              onReconnect={onReconnect}
            />
          )
        )
      );
      const banner = container.querySelector("[data-testid='file-editor-link-banner']");
      expect(banner?.textContent).toContain(heading);
      expect(banner?.textContent).toContain("The connection to box was lost.");
      expect(banner?.textContent).toContain(next);
      const btn = container.querySelector<HTMLButtonElement>(
        "[data-testid='file-editor-link-reconnect']"
      );
      expect(btn?.textContent).toBe(verb);
      act(() => btn?.click());
      expect(onReconnect).toHaveBeenCalledTimes(1);
    }
  );

  it.each(["failed", "ended"] as const)("offers its verb while the link is %s", (link) => {
    const onReconnect = vi.fn();
    act(() =>
      root.render(
        withTooltip(
          <EditorLinkBanner
            link={link}
            host="box"
            dirty
            onSaveLocalCopy={() => {}}
            onReconnect={onReconnect}
          />
        )
      )
    );
    const btn = container.querySelector<HTMLButtonElement>(
      "[data-testid='file-editor-link-reconnect']"
    );
    expect(btn?.textContent).toBe(link === "failed" ? "Retry" : "Reconnect");
    act(() => btn?.click());
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it("offers none while reconnecting or without a session to reconnect", () => {
    act(() =>
      root.render(
        withTooltip(
          <EditorLinkBanner
            link="reconnecting"
            host="box"
            dirty={false}
            onSaveLocalCopy={() => {}}
            onReconnect={() => {}}
          />
        )
      )
    );
    expect(container.querySelector("[data-testid='file-editor-link-reconnect']")).toBeNull();
    act(() =>
      root.render(
        withTooltip(
          <EditorLinkBanner link="ended" host="box" dirty={false} onSaveLocalCopy={() => {}} />
        )
      )
    );
    expect(container.querySelector("[data-testid='file-editor-link-reconnect']")).toBeNull();
  });
});

describe("EditorLinkBanner session lost for good (#9004)", () => {
  it.each(["failed", "ended"] as const)(
    "says it can't be resumed and offers Start new shell in place of Reconnect (%s)",
    (link) => {
      const onStartNewShell = vi.fn();
      const onReconnect = vi.fn();
      act(() =>
        root.render(
          withTooltip(
            <EditorLinkBanner
              link={link}
              host="box"
              dirty
              onSaveLocalCopy={() => {}}
              onReconnect={onReconnect}
              onStartNewShell={onStartNewShell}
            />
          )
        )
      );
      const banner = container.querySelector("[data-testid='file-editor-link-banner']");
      expect(banner?.textContent).toMatch(/The session on box can't be resumed\./);
      expect(banner?.textContent).toMatch(
        /Your changes are kept here\. Start a new shell to save\./
      );
      expect(banner?.textContent).not.toMatch(/Reconnect/);
      expect(container.querySelector("[data-testid='file-editor-link-reconnect']")).toBeNull();
      // The unsaved text can still be kept on this computer.
      expect(container.querySelector("[data-testid='file-editor-link-save-local']")).not.toBeNull();
      const btn = container.querySelector<HTMLButtonElement>(
        "[data-testid='file-editor-link-new-shell']"
      );
      expect(btn?.textContent).toBe("Start new shell");
      act(() => btn?.click());
      expect(onStartNewShell).toHaveBeenCalledTimes(1);
      expect(onReconnect).not.toHaveBeenCalled();
    }
  );

  it("never asks for a Reconnect it does not offer", () => {
    act(() =>
      root.render(
        withTooltip(
          <EditorLinkBanner link="ended" host="box" dirty={false} onSaveLocalCopy={() => {}} />
        )
      )
    );
    const banner = container.querySelector("[data-testid='file-editor-link-banner']");
    expect(banner?.textContent).not.toMatch(/Reconnect/);
  });
});
