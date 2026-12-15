import { describe, it, expect } from "vitest";
import {
  LARGE_PASTE_THRESHOLD,
  ONE_LINE_PASTE_MAX,
  PASTE_PREVIEW_LINE_MAX,
  canPasteAsOneLine,
  countPasteLines,
  joinPasteLines,
  pasteConfirmKind,
  pastePreview,
} from "./pasteSafety";

const base = { bracketedPaste: false, broadcastTargetCount: 0, warnMultiLinePaste: true };

describe("pasteConfirmKind (#6748)", () => {
  it("asks for a multi-line paste when bracketed paste is off", () => {
    expect(pasteConfirmKind({ ...base, text: "ls\nreload\n" })).toBe("multi-line");
    expect(pasteConfirmKind({ ...base, text: "a\r\nb" })).toBe("multi-line");
    expect(pasteConfirmKind({ ...base, text: "a\rb" })).toBe("multi-line");
  });

  it("does not ask when bracketed paste is on", () => {
    expect(pasteConfirmKind({ ...base, bracketedPaste: true, text: "ls\nreload\n" })).toBe("none");
  });

  it("does not ask for a single line", () => {
    expect(pasteConfirmKind({ ...base, text: "echo hello" })).toBe("none");
  });

  it("respects the opt-out", () => {
    expect(pasteConfirmKind({ ...base, warnMultiLinePaste: false, text: "a\nb" })).toBe("none");
  });

  it("keeps the size gate whatever the mode or setting", () => {
    const big = "x".repeat(LARGE_PASTE_THRESHOLD + 1);
    expect(pasteConfirmKind({ ...base, text: big })).toBe("large");
    expect(
      pasteConfirmKind({ ...base, bracketedPaste: true, warnMultiLinePaste: false, text: big })
    ).toBe("large");
  });

  it("names the multi-line reason for a large multi-line unbracketed paste", () => {
    const big = "x\n".repeat(LARGE_PASTE_THRESHOLD);
    expect(pasteConfirmKind({ ...base, text: big })).toBe("multi-line");
  });

  it("always asks for a multi-line broadcast paste, even with the opt-out", () => {
    expect(
      pasteConfirmKind({
        ...base,
        bracketedPaste: true,
        warnMultiLinePaste: false,
        broadcastTargetCount: 3,
        text: "a\nb",
      })
    ).toBe("broadcast");
  });
});

describe("paste line helpers", () => {
  it("counts lines without an extra one for a trailing break", () => {
    expect(countPasteLines("one")).toBe(1);
    expect(countPasteLines("one\n")).toBe(1);
    expect(countPasteLines("one\r\ntwo\rthree\n")).toBe(3);
  });

  it("previews the first lines and counts the rest", () => {
    const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");
    expect(pastePreview(text)).toEqual({
      lines: ["line 1", "line 2", "line 3", "line 4", "line 5"],
      more: 7,
    });
    expect(pastePreview("a\nb")).toEqual({ lines: ["a", "b"], more: 0 });
  });

  it("cuts long preview lines", () => {
    const { lines } = pastePreview("y".repeat(PASTE_PREVIEW_LINE_MAX + 10));
    expect(lines[0]).toHaveLength(PASTE_PREVIEW_LINE_MAX + 1);
    expect(lines[0].endsWith("…")).toBe(true);
  });

  it("joins lines with spaces and drops trailing breaks", () => {
    expect(joinPasteLines("a\nb\r\nc\n\n")).toBe("a b c");
    expect(joinPasteLines("a\rb")).toBe("a b");
  });

  it("offers one-line paste only for multi-line text within the limit", () => {
    expect(canPasteAsOneLine("a\nb")).toBe(true);
    expect(canPasteAsOneLine("single")).toBe(false);
    expect(canPasteAsOneLine("a\n" + "x".repeat(ONE_LINE_PASTE_MAX))).toBe(false);
  });
});
