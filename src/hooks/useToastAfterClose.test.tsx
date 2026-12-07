/**
 * useToastAfterClose (#6718): a dialog's result toast is held until the dialog
 * has closed, so it lands in the toast stack instead of the dialog's inline
 * status line (#5830), which the close would take down unseen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { Modal } from "@/components/ui/Modal";
import { inlineStatusLive } from "@/test/inlineStatusProbe";
import { useToastAfterClose } from "./useToastAfterClose";

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

let container: HTMLDivElement;
let root: Root;
/** Each raised message, with whether a dialog status line was live then. */
let raised: { message: string; inline: boolean }[];

function raise(message: string): () => void {
  return () => raised.push({ message, inline: inlineStatusLive() });
}

/** Holds `afterClose` and `setOpen` so the test can drive the dialog. */
const handle: {
  afterClose?: (fn: () => void) => void;
  setOpen?: (open: boolean) => void;
} = {};

function Dialog({ open }: { open: boolean }) {
  handle.afterClose = useToastAfterClose(open);
  return (
    <Modal open={open} onOpenChange={() => undefined} title="Probe" description="Probe dialog">
      <p>body</p>
    </Modal>
  );
}

function Host({ initiallyOpen = true }: { initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  handle.setOpen = setOpen;
  return <Dialog open={open} />;
}

beforeEach(() => {
  raised = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useToastAfterClose", () => {
  it("holds the message while the dialog is open and raises it once it closed", async () => {
    await act(async () => root.render(<Host />));
    expect(inlineStatusLive()).toBe(true);

    act(() => handle.afterClose!(raise("done")));
    expect(raised).toEqual([]);

    await act(async () => handle.setOpen!(false));
    expect(raised).toEqual([{ message: "done", inline: false }]);
  });

  it("raises held messages once, in order", async () => {
    await act(async () => root.render(<Host />));
    act(() => {
      handle.afterClose!(raise("first"));
      handle.afterClose!(raise("second"));
    });
    await act(async () => handle.setOpen!(false));
    await act(async () => handle.setOpen!(true));
    await act(async () => handle.setOpen!(false));

    expect(raised.map((r) => r.message)).toEqual(["first", "second"]);
    expect(raised.every((r) => !r.inline)).toBe(true);
  });

  it("raises a held message after the dialog's status line is gone when it unmounts", async () => {
    await act(async () => root.render(<Host />));
    act(() => handle.afterClose!(raise("dropped")));

    await act(async () => root.render(<p>no dialog</p>));

    expect(raised).toEqual([{ message: "dropped", inline: false }]);
  });

  it("raises right away when the dialog is already closed", async () => {
    await act(async () => root.render(<Host initiallyOpen={false} />));
    act(() => handle.afterClose!(raise("late")));
    expect(raised).toEqual([{ message: "late", inline: false }]);
  });
});
