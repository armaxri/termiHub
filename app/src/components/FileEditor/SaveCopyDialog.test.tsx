import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SaveCopyDialog, type SaveCopyDialogProps } from "./SaveCopyDialog";

let container: HTMLDivElement;
let root: Root;

/** SaveCopyDialog renders through a Radix Dialog portal, so query the document. */
function queryDoc(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function pathInput(): HTMLInputElement {
  return queryDoc("save-copy-input") as HTMLInputElement;
}

function setPath(value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(pathInput(), value);
    pathInput().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function handlers() {
  return { onSubmit: vi.fn(), onCancel: vi.fn() };
}

function render(props: Partial<SaveCopyDialogProps> = {}, h = handlers()) {
  const merged: SaveCopyDialogProps = {
    open: true,
    defaultPath: "/home/user/report (copy).log",
    busy: false,
    onSubmit: h.onSubmit,
    onCancel: h.onCancel,
    ...props,
  };
  act(() => {
    root.render(<SaveCopyDialog {...merged} />);
  });
  return h;
}

describe("SaveCopyDialog", () => {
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

  it("submits exactly once per Enter in the path field (#8651)", () => {
    const h = render();
    act(() => {
      pathInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(h.onSubmit).toHaveBeenCalledTimes(1);
    expect(h.onSubmit).toHaveBeenCalledWith({
      kind: "remote",
      path: "/home/user/report (copy).log",
    });
  });

  it("says the copy is UTF-8 when the file is in another encoding (#10305)", () => {
    render({ sourceEncoding: "UTF-16 LE" });
    expect(queryDoc("save-copy-encoding")!.textContent).toBe(
      "The copy is written as UTF-8; the original stays in UTF-16 LE."
    );
  });

  it("says nothing about the encoding for a UTF-8 file", () => {
    render();
    expect(queryDoc("save-copy-encoding")).toBeNull();
  });

  it("renders nothing while closed", () => {
    render({ open: false });
    expect(queryDoc("save-copy-dialog")).toBeNull();
  });

  it("renders the title, prompt, and default path when open", () => {
    render();
    const dialog = queryDoc("save-copy-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Save a copy");
    expect(pathInput().value).toBe("/home/user/report (copy).log");
  });

  it("submits the trimmed path via the confirm button", () => {
    const h = render();
    setPath("  /srv/out.log  ");
    act(() => queryDoc("save-copy-submit")?.click());
    expect(h.onSubmit).toHaveBeenCalledWith({ kind: "remote", path: "/srv/out.log" });
  });

  it("submits on Enter in the path field", () => {
    const h = render();
    setPath("/tmp/copy.txt");
    act(() => {
      pathInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(h.onSubmit).toHaveBeenCalledTimes(1);
    expect(h.onSubmit).toHaveBeenCalledWith({ kind: "remote", path: "/tmp/copy.txt" });
  });

  it("shows the explanation as visible body text, saying unsaved edits are included (#8662)", () => {
    render();
    const text = queryDoc("save-copy-explanation");
    expect(text).not.toBeNull();
    expect(text?.textContent).toContain("including unsaved changes");
    // Visible: it sits in the dialog body, not in a 1px screen-reader-only clip.
    expect(text?.closest(".ui-modal__body")).not.toBeNull();
    expect((text as HTMLElement).style.clip).toBe("");
    // The dialog is described by that visible text.
    expect(queryDoc("save-copy-dialog")?.getAttribute("aria-describedby")).toBe(text?.id);
  });

  it("names the host and offers this computer as the other destination (#8662)", () => {
    const h = render({ hostName: "web1" });
    expect(queryDoc("save-copy-dest-remote")).not.toBeNull();
    expect(queryDoc("save-copy-dialog")?.textContent).toContain("On web1");
    act(() => queryDoc("save-copy-dest-local")?.click());
    // No remote path on this computer: the native Save dialog picks it next.
    expect(queryDoc("save-copy-input")).toBeNull();
    expect(queryDoc("save-copy-submit")?.textContent).toContain("Choose location");
    act(() => queryDoc("save-copy-submit")?.click());
    expect(h.onSubmit).toHaveBeenCalledWith({ kind: "local" });
  });

  it("disables submit and ignores confirm when the path is blank", () => {
    const h = render();
    setPath("   ");
    expect((queryDoc("save-copy-submit") as HTMLButtonElement).disabled).toBe(true);
    act(() => queryDoc("save-copy-submit")?.click());
    expect(h.onSubmit).not.toHaveBeenCalled();
  });

  it("shows a saving label, disables the controls, and blocks submit while busy", () => {
    const h = render({ busy: true });
    expect(queryDoc("save-copy-submit")?.textContent).toContain("Saving…");
    expect((queryDoc("save-copy-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(pathInput().disabled).toBe(true);
    act(() => queryDoc("save-copy-submit")?.click());
    expect(h.onSubmit).not.toHaveBeenCalled();
  });

  it("cancels via the cancel button", () => {
    const h = render();
    act(() => queryDoc("save-copy-cancel")?.click());
    expect(h.onCancel).toHaveBeenCalledTimes(1);
  });

  it("resets an edited path back to the suggestion when reopened", () => {
    const h = render({ open: true, defaultPath: "/a/first.copy" });
    setPath("/edited/by/user");
    expect(pathInput().value).toBe("/edited/by/user");
    // Close, then reopen with a fresh suggestion.
    render({ open: false, defaultPath: "/a/first.copy" }, h);
    render({ open: true, defaultPath: "/b/second.copy" }, h);
    expect(pathInput().value).toBe("/b/second.copy");
  });

  it("starts on the remote destination again when reopened", () => {
    const h = render();
    act(() => queryDoc("save-copy-dest-local")?.click());
    expect(queryDoc("save-copy-input")).toBeNull();
    render({ open: false }, h);
    render({ open: true }, h);
    expect(queryDoc("save-copy-input")).not.toBeNull();
  });

  it("lays out its sections with the shared dialog section spacing (#10121)", () => {
    render();
    const explanation = queryDoc("save-copy-explanation")!;
    const stack = explanation.parentElement!;
    expect(stack.classList.contains("ui-dialog-sections")).toBe(true);
    // The explanation, the "Save to" choice and the path field are siblings in
    // that one stack, so its gap separates them; none carries its own margin.
    expect(stack.contains(queryDoc("save-copy-destination"))).toBe(true);
    const sections = Array.from(stack.children);
    expect(sections).toHaveLength(3);
    expect(sections[2].contains(pathInput())).toBe(true);
  });
});
