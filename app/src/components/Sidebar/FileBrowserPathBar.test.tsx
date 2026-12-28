import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createRef } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  FileBrowserPathBar,
  isEditPathShortcut,
  type FileBrowserPathBarHandle,
} from "./FileBrowserPathBar";
import { TooltipProvider } from "@/components/ui";
import { tooltipOf } from "@/test/tooltip";
import type { Platform } from "@/utils/platform";
import { t } from "@/i18n/catalog";
import { addressOfBytes, rawBytes } from "@/utils/rawPath";
import { joinPath } from "@/utils/paths";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** Every breadcrumb segment (`file-browser-crumb-<label>`), in order. */
function crumbsAll(): HTMLElement[] {
  return Array.from(container.querySelectorAll('[data-testid^="file-browser-crumb-"]'));
}

const handle = createRef<FileBrowserPathBarHandle>();

function render(
  currentPath: string,
  onNavigate = vi.fn(),
  disabled = false,
  localPlatform?: Platform,
  onCopyPath?: () => void
) {
  act(() => {
    root.render(
      <TooltipProvider>
        <FileBrowserPathBar
          ref={handle}
          currentPath={currentPath}
          onNavigate={onNavigate}
          disabled={disabled}
          localPlatform={localPlatform}
          onCopyPath={onCopyPath}
        />
      </TooltipProvider>
    );
  });
  return onNavigate;
}

/** Run `fn` with a macOS user agent (the keybinding defaults are per platform). */
function asMac<T>(fn: () => T): T {
  const original = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", {
    value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    configurable: true,
  });
  try {
    return fn();
  } finally {
    if (original) Object.defineProperty(navigator, "userAgent", original);
    else delete (navigator as { userAgent?: string }).userAgent;
  }
}

function keyDown(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

/** Set a controlled input's value the way React detects (native setter + input event). */
function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("FileBrowserPathBar", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders one clickable breadcrumb per path segment", () => {
    render("/usr/local");
    const crumbs = crumbsAll();
    // "/", "usr", "local"
    expect(crumbs.map((c) => c.textContent)).toEqual(["/", "usr", "local"]);
    // Each segment carries its own id, so a drag can target one ancestor.
    expect(crumbs.map((c) => c.dataset.testid)).toEqual([
      "file-browser-crumb-/",
      "file-browser-crumb-usr",
      "file-browser-crumb-local",
    ]);
  });

  it("navigates to a crumb's cumulative path when an ancestor crumb is clicked", () => {
    const onNavigate = render("/usr/local");
    const crumbs = crumbsAll();
    act(() => crumbs[1].click()); // "usr"
    expect(onNavigate).toHaveBeenCalledWith("/usr");
  });

  it("edits the path, not navigates, when the current (leaf) folder is clicked", () => {
    const onNavigate = render("/usr/local");
    const crumbs = crumbsAll();
    const last = crumbs[crumbs.length - 1] as HTMLButtonElement;
    // Still a focusable button, so the keyboard reaches the editor too.
    expect(last.disabled).toBe(false);
    expect(last.getAttribute("aria-current")).toBe("location");
    act(() => last.click());
    expect(onNavigate).not.toHaveBeenCalled();
    const input = query("file-browser-path-input") as HTMLInputElement | null;
    expect(input?.value).toBe("/usr/local");
  });

  it("switches to a pre-filled text input when the empty part of the bar is clicked", () => {
    render("/etc");
    act(() => query("file-browser-path-edit")?.click());
    const input = query("file-browser-path-input") as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input?.value).toBe("/etc");
    // Breadcrumbs are replaced by the editor.
    expect(query("file-browser-current-path")).toBeNull();
  });

  it("has no separate edit button", () => {
    render("/etc");
    expect(container.querySelector('button[aria-label="Edit path"]')).toBeNull();
    // The empty-space trigger is pointer-only; it is not a tab stop.
    expect(query("file-browser-path-edit")?.tagName).toBe("SPAN");
  });

  it("selects the full path when the editor opens", async () => {
    render("/var/www/vhosts/example.com");
    act(() => handle.current?.startEditing());
    await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
    const input = query("file-browser-path-input") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("/var/www/vhosts/example.com".length);
  });

  it("opens the editor through the imperative handle (the shortcut path)", () => {
    render("/etc");
    act(() => handle.current?.startEditing());
    expect((query("file-browser-path-input") as HTMLInputElement).value).toBe("/etc");
  });

  it("copies the full path from a button at the bar's end (#5833)", () => {
    const onCopyPath = vi.fn();
    act(() => {
      root.render(
        <TooltipProvider>
          <FileBrowserPathBar
            currentPath="/home/user"
            onNavigate={vi.fn()}
            onCopyPath={onCopyPath}
          />
        </TooltipProvider>
      );
    });
    const copy = query("file-browser-path-copy")!;
    expect(copy.getAttribute("aria-label")).toBe("Copy path");
    act(() => copy.click());
    expect(onCopyPath).toHaveBeenCalledTimes(1);
    // Copying never opens the editor.
    expect(query("file-browser-path-input")).toBeNull();
  });

  it("shows no copy button without a copy handler or while disabled", () => {
    render("/home/user");
    expect(query("file-browser-path-copy")).toBeNull();
    act(() => {
      root.render(
        <TooltipProvider>
          <FileBrowserPathBar currentPath="" onNavigate={vi.fn()} onCopyPath={vi.fn()} disabled />
        </TooltipProvider>
      );
    });
    expect(query("file-browser-path-copy")).toBeNull();
  });

  it("stays read-only while disabled", () => {
    render("/etc", vi.fn(), true);
    expect(query("file-browser-path-edit")).toBeNull();
    act(() => handle.current?.startEditing());
    expect(query("file-browser-path-input")).toBeNull();
  });

  it("cancels editing on blur", () => {
    const onNavigate = render("/etc");
    act(() => query("file-browser-path-edit")?.click());
    const input = query("file-browser-path-input") as HTMLInputElement;
    typeInto(input, "/tmp");
    act(() => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(query("file-browser-current-path")).not.toBeNull();
  });

  it("navigates to the typed path on Enter", () => {
    const onNavigate = render("/etc");
    act(() => query("file-browser-path-edit")?.click());
    const input = query("file-browser-path-input") as HTMLInputElement;
    typeInto(input, "/var/log");
    keyDown(input, "Enter");
    expect(onNavigate).toHaveBeenCalledWith("/var/log");
    // Editor closes back to breadcrumbs after committing.
    expect(query("file-browser-current-path")).not.toBeNull();
  });

  it("cancels editing on Escape without navigating", () => {
    const onNavigate = render("/etc");
    act(() => query("file-browser-path-edit")?.click());
    const input = query("file-browser-path-input") as HTMLInputElement;
    typeInto(input, "/should/not/apply");
    keyDown(input, "Escape");
    expect(onNavigate).not.toHaveBeenCalled();
    expect(query("file-browser-current-path")).not.toBeNull();
  });

  it("does not navigate on Enter when the typed path is unchanged", () => {
    const onNavigate = render("/etc");
    act(() => query("file-browser-path-edit")?.click());
    const input = query("file-browser-path-input") as HTMLInputElement;
    keyDown(input, "Enter");
    expect(onNavigate).not.toHaveBeenCalled();
  });
});

describe("FileBrowserPathBar — a folder whose name is not valid UTF-8 (#7866)", () => {
  /** `/tmp/bad\xFF`, shown as `/tmp/bad\uFFFD`. */
  const RAW = addressOfBytes(Uint8Array.from([...new TextEncoder().encode("/tmp/bad"), 0xff]));
  const SUB = joinPath(RAW, "sub");
  const LOSSY = t("files.typedPath.lossy");

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function openEditor(): HTMLInputElement {
    act(() => query("file-browser-path-edit")?.click());
    return query("file-browser-path-input") as HTMLInputElement;
  }

  it("shows the lossy text and stays put when it is committed unchanged", () => {
    const onNavigate = render(SUB);
    const input = openEditor();
    expect(input.value).toBe("/tmp/bad\uFFFD/sub");
    keyDown(input, "Enter");
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("opens a typed child of the raw folder by its bytes, never the lossy twin", () => {
    const onNavigate = render(SUB);
    const input = openEditor();
    typeInto(input, "/tmp/bad\uFFFD/sub/deeper");
    keyDown(input, "Enter");
    expect(onNavigate).toHaveBeenCalledTimes(1);
    const target = onNavigate.mock.calls[0][0] as string;
    expect(rawBytes(target)).toEqual(rawBytes(joinPath(SUB, "deeper")));
  });

  it("opens a raw ancestor typed by its shown text by its bytes", () => {
    const onNavigate = render(SUB);
    const input = openEditor();
    typeInto(input, "/tmp/bad\uFFFD");
    keyDown(input, "Enter");
    expect(onNavigate).toHaveBeenCalledWith(RAW);
  });

  it("refuses a typed U+FFFD it cannot map to bytes, and says why inline", () => {
    const onNavigate = render("/tmp");
    const input = openEditor();
    typeInto(input, "/tmp/bad\uFFFD");
    keyDown(input, "Enter");
    expect(onNavigate).not.toHaveBeenCalled();
    // The editor stays open with the reason; editing clears it.
    expect(query("file-browser-path-input")).not.toBeNull();
    const error = query("file-browser-path-error");
    expect(error?.textContent).toBe(LOSSY);
    expect(error?.getAttribute("role")).toBe("alert");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    typeInto(input, "/tmp/other");
    expect(query("file-browser-path-error")).toBeNull();
    keyDown(input, "Enter");
    expect(onNavigate).toHaveBeenCalledWith("/tmp/other");
  });
});

describe("FileBrowserPathBar — native Windows paths (#7186)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function openEditor(): HTMLInputElement {
    act(() => query("file-browser-path-edit")?.click());
    return query("file-browser-path-input") as HTMLInputElement;
  }

  it("shows a local Windows path's tooltip with backslashes", () => {
    render("C:/Users/me", vi.fn(), false, "windows", vi.fn());
    // The copy button names the full path; the bar has no native title (#9874).
    expect(query("file-browser-current-path")?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(query("file-browser-path-copy"))).toBe("Copy path\nC:\\Users\\me");
  });

  it("shows a WSL share root and tooltip in native UNC form", () => {
    render("//wsl$/Ubuntu/home", vi.fn(), false, "windows", vi.fn());
    expect(tooltipOf(query("file-browser-path-copy"))).toBe("Copy path\n\\\\wsl$\\Ubuntu\\home");
    // The root crumb keeps its internal test id but reads natively.
    expect(query("file-browser-crumb-//wsl$/Ubuntu")?.textContent).toBe("\\\\wsl$\\Ubuntu");
  });

  it("opens the editor on the native form of a local Windows path", () => {
    render("C:/Users/me", vi.fn(), false, "windows");
    const input = openEditor();
    expect(input.value).toBe("C:\\Users\\me");
    expect(input.hasAttribute("title")).toBe(false);
  });

  it.each([
    ["C:\\Windows\\System32", "C:/Windows/System32"],
    ["C:/Windows/System32", "C:/Windows/System32"],
    ["\\\\wsl$\\Ubuntu\\tmp", "//wsl$/Ubuntu/tmp"],
  ])("accepts the typed path %s and navigates to %s", (typed, internal) => {
    const onNavigate = render("C:/Users/me", vi.fn(), false, "windows");
    const input = openEditor();
    typeInto(input, typed);
    keyDown(input, "Enter");
    expect(onNavigate).toHaveBeenCalledWith(internal);
  });

  it("does not navigate when the native form is committed unchanged", () => {
    const onNavigate = render("C:/Users/me", vi.fn(), false, "windows");
    const input = openEditor();
    keyDown(input, "Enter");
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("shows and reads a remote path verbatim", () => {
    const onNavigate = render("/home/me", vi.fn(), false, undefined, vi.fn());
    expect(tooltipOf(query("file-browser-path-copy"))).toBe("Copy path\n/home/me");
    const input = openEditor();
    expect(input.value).toBe("/home/me");
    typeInto(input, "/home/me/a\\b");
    keyDown(input, "Enter");
    expect(onNavigate).toHaveBeenCalledWith("/home/me/a\\b");
  });
});

describe("isEditPathShortcut (#5540)", () => {
  const key = (init: KeyboardEventInit) =>
    new KeyboardEvent("keydown", { key: "l", code: "KeyL", ...init });

  it("matches Ctrl+L on Windows/Linux", () => {
    expect(isEditPathShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isEditPathShortcut(key({}))).toBe(false);
    expect(isEditPathShortcut(key({ metaKey: true }))).toBe(false);
  });

  it("matches Cmd+L on macOS", () => {
    asMac(() => {
      expect(isEditPathShortcut(key({ metaKey: true }))).toBe(true);
      expect(isEditPathShortcut(key({ ctrlKey: true }))).toBe(false);
    });
  });

  it("ignores a key typed while an IME composes", () => {
    expect(isEditPathShortcut(key({ ctrlKey: true, isComposing: true }))).toBe(false);
  });
});
