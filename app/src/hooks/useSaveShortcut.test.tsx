/**
 * The shared Save shortcut of the tab editors (#10061): Cmd+S on macOS and
 * Ctrl+S elsewhere runs Save from any field, consumes the key, and follows a
 * rebind of the file editor's Save.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot, Root } from "react-dom/client";
import { useSaveShortcut, saveShortcutTooltip } from "./useSaveShortcut";
import { clearOverrides, setOverride } from "@/services/keybindings";

function Harness({ onSave }: { onSave: () => void }) {
  const onKeyDown = useSaveShortcut(onSave);
  return (
    <div onKeyDown={onKeyDown}>
      <input data-testid="text" type="text" />
      <textarea data-testid="textarea" />
      {createPortal(<input data-testid="dialog-field" type="text" />, document.body)}
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;
const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setUserAgent(ua: string): void {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, get: () => ua });
}

function press(testId: string, init: KeyboardEventInit): KeyboardEvent {
  const el = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
  el.focus();
  const ev = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}

describe("useSaveShortcut (#10061)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
    if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  });

  it("runs Save on Ctrl+S outside macOS, from a single- and a multi-line field", () => {
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    const onSave = vi.fn();
    act(() => root.render(<Harness onSave={onSave} />));
    expect(press("text", { key: "s", code: "KeyS", ctrlKey: true }).defaultPrevented).toBe(true);
    press("textarea", { key: "s", code: "KeyS", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it("runs Save on Cmd+S on macOS, and not on Ctrl+S there", () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    const onSave = vi.fn();
    act(() => root.render(<Harness onSave={onSave} />));
    press("text", { key: "s", code: "KeyS", ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled();
    press("text", { key: "s", code: "KeyS", metaKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("stops the key there, so a global shortcut on the same key does not also run", () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    const onWindow = vi.fn();
    window.addEventListener("keydown", onWindow);
    act(() => root.render(<Harness onSave={vi.fn()} />));
    press("text", { key: "s", code: "KeyS", metaKey: true });
    window.removeEventListener("keydown", onWindow);
    expect(onWindow).not.toHaveBeenCalled();
  });

  it("leaves plain S and a held key's repeats alone", () => {
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    const onSave = vi.fn();
    act(() => root.render(<Harness onSave={onSave} />));
    expect(press("text", { key: "s", code: "KeyS" }).defaultPrevented).toBe(false);
    press("text", { key: "s", code: "KeyS", ctrlKey: true, repeat: true });
    expect(onSave).not.toHaveBeenCalled();
  });

  it("leaves the key to a dialog the editor opened (a portal)", () => {
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    const onSave = vi.fn();
    act(() => root.render(<Harness onSave={onSave} />));
    const ev = new KeyboardEvent("keydown", {
      key: "s",
      code: "KeyS",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.querySelector('[data-testid="dialog-field"]')!.dispatchEvent(ev);
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });

  it("follows a rebind of the file editor's Save", () => {
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    setOverride("editor-save", { key: "e", ctrl: true, shift: true });
    const onSave = vi.fn();
    act(() => root.render(<Harness onSave={onSave} />));
    press("text", { key: "s", code: "KeyS", ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled();
    press("text", { key: "E", code: "KeyE", ctrlKey: true, shiftKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("names the key in a Save button's tooltip", () => {
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    expect(saveShortcutTooltip("Save")).toBe("Save (Ctrl+S)");
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(saveShortcutTooltip("Save")).toBe("Save (Cmd+S)");
  });
});
