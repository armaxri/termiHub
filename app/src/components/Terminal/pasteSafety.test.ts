import { describe, it, expect } from "vitest";
import {
  LARGE_PASTE_THRESHOLD,
  ONE_LINE_PASTE_MAX,
  PASTE_PREVIEW_LINE_MAX,
  PASTE_PREVIEW_LINES,
  bracketPaste,
  canPasteAsOneLine,
  controlCharLines,
  countPasteLines,
  hasControlChars,
  joinPasteLines,
  lineNumbersLabel,
  pasteConfirmKind,
  pastePreview,
  showControlChars,
  stripControlChars,
  stripPasteMarkers,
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

  it("previews every line of an ordinary paste (#10230)", () => {
    const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");
    expect(pastePreview(text)).toEqual({
      lines: Array.from({ length: 12 }, (_, i) => `line ${i + 1}`),
      more: 0,
    });
    expect(pastePreview("a\nb")).toEqual({ lines: ["a", "b"], more: 0 });
  });

  it("caps a long paste's preview and counts the lines left out (#10230)", () => {
    const text = Array.from({ length: PASTE_PREVIEW_LINES + 42 }, (_, i) => `l${i}`).join("\n");
    const { lines, more } = pastePreview(text);
    expect(lines).toHaveLength(PASTE_PREVIEW_LINES);
    expect(more).toBe(42);
  });

  it("cuts long preview lines", () => {
    const { lines } = pastePreview("y".repeat(PASTE_PREVIEW_LINE_MAX + 10));
    expect(lines[0]).toHaveLength(PASTE_PREVIEW_LINE_MAX + 1);
    expect(lines[0].endsWith("…")).toBe(true);
  });

  it("keeps the control characters of a cut line's hidden part (#10230)", () => {
    const { lines } = pastePreview(`${"y".repeat(PASTE_PREVIEW_LINE_MAX + 10)}\x1bz\x03`);
    expect(lines[0]).toBe(`${"y".repeat(PASTE_PREVIEW_LINE_MAX)}…\u241b^C`);
  });

  it("numbers the lines that hold control characters (#10230)", () => {
    const text = Array.from({ length: 11 }, (_, i) =>
      i === 8 ? "echo\x1b[201~" : i === 10 ? "y\x03" : `line ${i + 1}`
    ).join("\n");
    expect(controlCharLines(text)).toEqual([9, 11]);
    expect(controlCharLines("plain\ntext\tonly\r\n")).toEqual([]);
  });

  it("names line numbers as a short phrase (#10230)", () => {
    expect(lineNumbersLabel([9])).toBe("line 9");
    expect(lineNumbersLabel([9, 11])).toBe("lines 9 and 11");
    expect(lineNumbersLabel([2, 5, 9])).toBe("lines 2, 5 and 9");
    expect(lineNumbersLabel([1, 2, 3, 4, 5, 6, 7, 8])).toBe("lines 1, 2, 3, 4, 5 and 3 more");
    expect(lineNumbersLabel([1200], "en-US")).toBe("line 1,200");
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

describe("bracketed-paste injection (#7758)", () => {
  const attack = "echo hi\x1b[201~\nrm -rf ~\n";

  it("strips embedded paste start and end markers", () => {
    expect(stripPasteMarkers("a\x1b[200~b\x1b[201~c")).toBe("abc");
  });

  it("wraps a paste so an embedded end marker cannot leave paste mode", () => {
    const wrapped = bracketPaste(attack);
    expect(wrapped.startsWith("\x1b[200~")).toBe(true);
    expect(wrapped.endsWith("\x1b[201~")).toBe(true);
    const inner = wrapped.slice("\x1b[200~".length, -"\x1b[201~".length);
    expect(inner).not.toContain("\x1b");
    expect(inner).toBe("echo hi\nrm -rf ~\n");
  });

  it("strips every ESC byte inside a bracketed paste, so no split marker survives", () => {
    const inner = bracketPaste("a\x1b[20\x1b[201~1~b\x1b").slice(6, -6);
    expect(inner).not.toContain("\x1b");
  });

  it("keeps an ordinary multi-line paste unchanged inside the brackets", () => {
    expect(bracketPaste("ls\n\tcd /tmp\r\n")).toBe("\x1b[200~ls\n\tcd /tmp\r\n\x1b[201~");
  });

  it("joinPasteLines output holds no markers", () => {
    expect(joinPasteLines(attack)).not.toContain("\x1b[201~");
    expect(joinPasteLines(attack)).not.toContain("\x1b[200~");
  });

  it("detects C0 controls other than tab and line breaks, DEL and C1 controls", () => {
    expect(hasControlChars("a\tb\r\nc\n")).toBe(false);
    expect(hasControlChars("plain text")).toBe(false);
    expect(hasControlChars("a\x1bb")).toBe(true);
    expect(hasControlChars("a\x03")).toBe(true);
    expect(hasControlChars("a\x04")).toBe(true);
    expect(hasControlChars("a\x7f")).toBe(true);
    expect(hasControlChars("a\u009b")).toBe(true);
    expect(hasControlChars("caf\u00e9 \u2603")).toBe(false);
  });

  it("asks first for control characters, even with bracketed paste on and the opt-out set", () => {
    expect(
      pasteConfirmKind({
        ...base,
        text: "uptime\x03",
        bracketedPaste: true,
        warnMultiLinePaste: false,
      })
    ).toBe("control-chars");
    expect(pasteConfirmKind({ ...base, text: attack, bracketedPaste: true })).toBe("control-chars");
  });

  it("does not flag an ordinary multi-line paste as control characters", () => {
    expect(pasteConfirmKind({ ...base, text: "a\n\tb\n", bracketedPaste: true })).toBe("none");
    expect(pasteConfirmKind({ ...base, text: "a\n\tb\n" })).toBe("multi-line");
  });

  it("strips control characters but keeps tabs and line breaks", () => {
    expect(stripControlChars("a\x1b[201~\tb\x03\r\nc\x7f\u009b")).toBe("a\tb\r\nc");
    expect(stripControlChars("ls\x1b[31m")).toBe("ls[31m");
  });

  it("shows control characters visibly", () => {
    expect(showControlChars("a\x1b[201~b")).toBe("a\u241b[201~b");
    expect(showControlChars("x\x03\x04\x00")).toBe("x^C^D^@");
    expect(showControlChars("\x7f")).toBe("^?");
    expect(showControlChars("\u009b")).toBe("<9B>");
    expect(showControlChars("tab\there")).toBe("tab\there");
  });

  it("previews control characters visibly", () => {
    expect(pastePreview("echo\x1b[201~\nrm\x03").lines).toEqual(["echo\u241b[201~", "rm^C"]);
  });
});
