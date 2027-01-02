/**
 * Move to… / Copy to… inside a folder whose name is not valid UTF-8 (#7866):
 * the destination shows the lossy text, maps it back to the raw address, joins
 * a relative entry on bytes and never acts on a lossy twin.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { MoveToDialog, type MoveToRequest } from "./MoveToDialog";
import type { FileEntry } from "@/types/connection";
import { t } from "@/i18n/catalog";
import { joinPath } from "@/utils/paths";
import { addressOfBytes, rawBytes } from "@/utils/rawPath";

let container: HTMLDivElement;
let root: Root;

/** `/tmp/bad\xFF/sub`, shown as `/tmp/bad�/sub`. */
const RAW = addressOfBytes(Uint8Array.from([...new TextEncoder().encode("/tmp/bad"), 0xff]));
const SUB = joinPath(RAW, "sub");

/** The item moved lives elsewhere: `SUB` is a real destination, not its own folder (#10184). */
const entry = { name: "a.txt", path: "/tmp/elsewhere/a.txt", isDirectory: false } as FileEntry;
const request: MoveToRequest = { entries: [entry], operation: "move" };

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function input(): HTMLInputElement {
  return query("move-to-destination") as HTMLInputElement;
}

function typeInto(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    query("move-to-submit")?.click();
  });
}

function render(currentPath: string) {
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  act(() => {
    root.render(
      <MoveToDialog
        request={request}
        currentPath={currentPath}
        onSubmit={onSubmit}
        onClose={onClose}
      />
    );
  });
  return { onSubmit, onClose };
}

describe("MoveToDialog in a folder whose name is not valid UTF-8 (#7866)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the lossy text and submits the raw address when it is unchanged", async () => {
    const { onSubmit, onClose } = render(SUB);
    expect(input().value).toBe("/tmp/bad�/sub");
    await submit();
    expect(onClose).toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledWith(request, SUB);
  });

  it("joins a relative destination onto the raw folder's bytes", async () => {
    const { onSubmit } = render(SUB);
    typeInto(input(), "inner/deep");
    await submit();
    const dest = onSubmit.mock.calls[0][1] as string;
    expect(rawBytes(dest)).toEqual(rawBytes(joinPath(joinPath(SUB, "inner"), "deep")));
  });

  it("keeps the bytes of the shown prefix when a subfolder is appended", async () => {
    const { onSubmit } = render(SUB);
    typeInto(input(), "/tmp/bad�/other");
    await submit();
    const dest = onSubmit.mock.calls[0][1] as string;
    expect(rawBytes(dest)).toEqual(rawBytes(joinPath(RAW, "other")));
  });

  it("submits an absolute text destination as it is", async () => {
    const { onSubmit } = render(SUB);
    typeInto(input(), "/home/me");
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(request, "/home/me");
  });

  it("refuses a typed U+FFFD it cannot map to bytes and says why", async () => {
    const { onSubmit, onClose } = render("/tmp");
    typeInto(input(), "/tmp/bad�");
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    const error = query("move-to-error");
    expect(error?.textContent).toBe(t("files.typedPath.lossy"));
    expect(error?.getAttribute("role")).toBe("alert");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    // A relative U+FFFD is refused too; editing clears the reason first.
    typeInto(input(), "x�");
    expect(query("move-to-error")).toBeNull();
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(query("move-to-error")).not.toBeNull();
  });

  it("still resolves a plain relative destination in a text folder", async () => {
    const { onSubmit } = render("/srv");
    typeInto(input(), "data");
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(request, "/srv/data");
  });
});
