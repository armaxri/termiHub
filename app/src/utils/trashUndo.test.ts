/**
 * The result toast of a local move to the Trash (#8812): Undo where the OS can
 * put the items back, Show in Trash where it can't, and a failure that names
 * what stayed in the Trash.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import type { ToastAction } from "@/components/ui/Toast/toast";
import { flushAsync } from "@/test/flushAsync";
import { trashReceipt } from "@/test/fileBrowserBackend";

const info = vi.fn();
const failure = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      info: (...args: unknown[]) => info(...args),
      failure: (f: ToastFailure) => failure(f),
    },
  };
});

const restore = vi.fn<(r: unknown) => Promise<void>>(() => Promise.resolve());
const showTrash = vi.fn<() => Promise<void>>(() => Promise.resolve());
vi.mock("@/services/api", () => ({
  localRestoreFromTrash: (r: unknown) => restore(r),
  localShowTrash: () => showTrash(),
}));

vi.mock("@/utils/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/platform")>();
  return { ...actual, getPlatform: () => "macos" as const };
});

import { offerTrashUndo, movedToTrashMessage } from "./trashUndo";

/** The message, action and link of the only info toast raised. */
function shownToast(): {
  message: string;
  action: ToastAction;
  link?: ToastAction;
  testId?: string;
} {
  expect(info).toHaveBeenCalledTimes(1);
  const [message, options] = info.mock.calls[0] as [
    string,
    { action: ToastAction; link?: ToastAction; testId?: string },
  ];
  return { message, action: options.action, link: options.link, testId: options.testId };
}

describe("offerTrashUndo (#8812)", () => {
  beforeEach(() => {
    info.mockClear();
    failure.mockClear();
    restore.mockClear();
    showTrash.mockClear();
    restore.mockImplementation(() => Promise.resolve());
  });

  it("names one item, or counts several", () => {
    expect(movedToTrashMessage(["a.txt"])).toBe("Moved “a.txt” to the Trash");
    expect(movedToTrashMessage(["a", "b", "c"])).toBe("Moved 3 items to the Trash");
  });

  it("raises nothing when no item was moved", () => {
    offerTrashUndo([], vi.fn());
    expect(info).not.toHaveBeenCalled();
  });

  it("offers Undo, which puts every item back and re-lists once", async () => {
    const onRestored = vi.fn();
    const receipts = [trashReceipt("/home/u/a.txt"), trashReceipt("/home/u/b.txt")];
    offerTrashUndo(receipts, onRestored);
    const { message, action, testId } = shownToast();
    expect(message).toBe("Moved 2 items to the Trash");
    expect(action.label).toBe("Undo");
    expect(testId).toBe("file-trash-undo");
    expect(restore).not.toHaveBeenCalled();

    action.onClick();
    await flushAsync();
    expect(restore.mock.calls.map(([r]) => r)).toEqual(receipts);
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(failure).not.toHaveBeenCalled();
  });

  it("links Show in Trash, not a fake Undo, where the OS can't put items back (#9226)", () => {
    offerTrashUndo([trashReceipt("/home/u/a.txt", { restorable: false })], vi.fn());
    const { message, action, link } = shownToast();
    expect(message).toBe("Moved “a.txt” to the Trash");
    expect(action).toBeUndefined();
    expect(link?.label).toBe("Show in Trash");
    expect(link?.testId).toBe("file-trash-show-link");
    link?.onClick();
    expect(showTrash).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
  });

  it("says why an item stayed in the Trash and offers to show it", async () => {
    restore.mockImplementation(() =>
      Promise.reject({ code: "already_exists", message: "“a.txt” can't go back." })
    );
    const onRestored = vi.fn();
    offerTrashUndo([trashReceipt("/home/u/a.txt")], onRestored);
    shownToast().action.onClick();
    await flushAsync();
    expect(onRestored).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledTimes(1);
    const f = failure.mock.calls[0][0] as ToastFailure;
    expect(f.title).toBe("Couldn't put back “a.txt”");
    expect(f.action).toBeUndefined();
    expect(f.link?.label).toBe("Show in Trash");
  });

  it("names the items that stayed and counts the ones put back", async () => {
    restore.mockImplementation((r) =>
      (r as { path: string }).path.endsWith("b.txt")
        ? Promise.reject(new Error("gone"))
        : Promise.resolve()
    );
    const onRestored = vi.fn();
    offerTrashUndo([trashReceipt("/home/u/a.txt"), trashReceipt("/home/u/b.txt")], onRestored);
    shownToast().action.onClick();
    await flushAsync();
    expect(onRestored).toHaveBeenCalledTimes(1);
    const f = failure.mock.calls[0][0] as ToastFailure;
    expect(f.title).toBe("Couldn't put back 1 item");
    expect(f.reason).toBe("b.txt (1 item put back)");
  });

  it("reads a Windows path's name", () => {
    offerTrashUndo([trashReceipt("C:\\Users\\u\\a.txt")], vi.fn());
    expect(shownToast().message).toBe("Moved “a.txt” to the Trash");
  });
});
