/**
 * The one toast for a file termiHub just saved (#8816, #10113, #10200): every
 * "saved to a file" outcome names the file, shows its path, and leads to it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "@/components/ui";
import { showFileInFolder } from "@/utils/showFileInFolder";
import { openEditorFile } from "@/utils/showTabInWindow";
import { revealFileLink, savedFileName, toastSavedFile } from "./savedFileToast";

vi.mock("@/components/ui", () => ({
  toast: { success: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/utils/showFileInFolder", () => ({ showFileInFolder: vi.fn() }));
vi.mock("@/utils/showTabInWindow", () => ({ openEditorFile: vi.fn(() => Promise.resolve()) }));

type Opts = {
  description?: string;
  details?: readonly string[];
  testId?: string;
  action?: { label: string; onClick: () => void; testId?: string };
  cancel?: unknown;
  link?: { label: string; onClick: () => void; testId?: string };
};

function successOpts(): Opts {
  return vi.mocked(toast.success).mock.calls[0][1] as Opts;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("toastSavedFile", () => {
  it("draws Open as the action and the file-manager action as the link", async () => {
    toastSavedFile({ title: "Saved “out.txt”", path: "/tmp/out.txt", testId: "out-saved" });
    expect(toast.success).toHaveBeenCalledWith("Saved “out.txt”", expect.anything());
    const opts = successOpts();
    expect(opts).toMatchObject({ description: "/tmp/out.txt", testId: "out-saved" });
    expect(opts.action?.testId).toBe("out-saved-open");
    expect(opts.link?.testId).toBe("out-saved-show");
    expect(opts.cancel).toBeUndefined();
    opts.action?.onClick();
    await vi.waitFor(() => expect(openEditorFile).toHaveBeenCalledWith("/tmp/out.txt", false));
    opts.link?.onClick();
    expect(showFileInFolder).toHaveBeenCalledWith("/tmp/out.txt", "out.txt");
  });

  it("offers no Open for a file the editor cannot show, such as a zip", () => {
    toastSavedFile({ title: "Saved", path: "/tmp/d.zip", testId: "d", openable: false });
    expect(successOpts().action).toBeUndefined();
    expect(successOpts().link?.testId).toBe("d-show");
  });

  it("adds a note after the path, and passes details through", () => {
    toastSavedFile({
      title: "Saved",
      path: "/tmp/logs.txt",
      testId: "l",
      note: "Identifiers are masked.",
      details: ["one", "two"],
    });
    expect(successOpts().description).toBe("/tmp/logs.txt. Identifiers are masked.");
    expect(successOpts().details).toEqual(["one", "two"]);
  });

  it("uses the warning tone when something is missing from the file", () => {
    toastSavedFile({ title: "Saved, partly", path: "/tmp/out.txt", testId: "t", tone: "warning" });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith("Saved, partly", expect.anything());
  });
});

describe("revealFileLink", () => {
  it("is tagged with its test id and named per platform", () => {
    const link = revealFileLink("/tmp/out.txt", "x-show");
    expect(link.testId).toBe("x-show");
    expect(link.label).toBeTruthy();
  });
});

describe("savedFileName", () => {
  it("is the file's name, quoted", () => {
    expect(savedFileName("/tmp/dir/ping-a.csv")).toBe("“ping-a.csv”");
    expect(savedFileName("C:\\Users\\me\\logs.txt")).toBe("“logs.txt”");
  });
});
