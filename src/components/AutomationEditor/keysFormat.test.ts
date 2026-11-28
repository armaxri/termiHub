import { describe, it, expect } from "vitest";
import {
  escapeMacroStepData,
  formatMacroStepData,
  keyTokens,
  parseMacroStepText,
  macroPreviewLines,
} from "./keysFormat";

describe("formatMacroStepData", () => {
  it("passes printable characters through unchanged", () => {
    expect(formatMacroStepData("ls -la")).toBe("ls -la");
  });

  it("names Enter, Tab and Esc as the editor's chips do (#6226)", () => {
    expect(formatMacroStepData("ls\r")).toBe("ls Enter");
    expect(formatMacroStepData("\t")).toBe("Tab");
    expect(formatMacroStepData("\x1b")).toBe("Esc");
    expect(formatMacroStepData("ls \r")).toBe("ls Enter");
    expect(formatMacroStepData("\x1b[Aecho\r")).toBe("↑ echo Enter");
  });

  it("names every other control key, never with a glyph or caret token", () => {
    expect(formatMacroStepData("\x03")).toBe("Ctrl+C");
    expect(formatMacroStepData("\x1c")).toBe("Ctrl+\\");
    expect(formatMacroStepData("\x7f")).toBe("Backspace");
    expect(formatMacroStepData("q\x03\r")).toBe("q Ctrl+C Enter");
    for (const glyph of ["⏎", "⌃", "⇥", "⎋", "^"]) {
      expect(formatMacroStepData("a\r\t\x1b\x03\x01\x1c\n")).not.toContain(glyph);
    }
  });

  it("truncates long input with an ellipsis", () => {
    const long = "a".repeat(200);
    const out = formatMacroStepData(long, 10);
    expect(out).toHaveLength(10);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("macroPreviewLines", () => {
  it("cuts a keystroke recording into the lines it types (#5680)", () => {
    expect(
      macroPreviewLines([
        { data: "e", delayMs: 0 },
        { data: "cho hi", delayMs: 5 },
        { data: "\r", delayMs: 5 },
        { data: "ls -la\r\n", delayMs: 5 },
      ])
    ).toEqual(["echo hi", "ls -la"]);
  });

  it("keeps one line per hand-authored step and drops blank lines", () => {
    expect(
      macroPreviewLines([
        { data: "echo one\r", delayMs: 0 },
        { data: "\r", delayMs: 0 },
        { data: "echo two\n", delayMs: 0 },
      ])
    ).toEqual(["echo one", "echo two"]);
  });

  it("names non-Enter control keys as the chips do", () => {
    expect(macroPreviewLines([{ data: "top\rq\x03", delayMs: 0 }])).toEqual(["top", "q Ctrl+C"]);
  });

  it("returns no lines for no steps", () => {
    expect(macroPreviewLines([])).toEqual([]);
  });
});

describe("escapeMacroStepData", () => {
  it("leaves printable text unchanged", () => {
    expect(escapeMacroStepData("ls -la | grep x")).toBe("ls -la | grep x");
    expect(escapeMacroStepData("héllo ✓")).toBe("héllo ✓");
  });

  it("uses the row's glyphs for Enter, Tab and Esc, and short escapes for LF and backslash", () => {
    expect(escapeMacroStepData("ls\r")).toBe("ls⏎");
    expect(escapeMacroStepData("a\nb\tc")).toBe("a\\nb⇥c");
    expect(escapeMacroStepData("\x1b[A")).toBe("⎋[A");
    expect(escapeMacroStepData("C:\\dir")).toBe("C:\\\\dir");
  });

  it("writes a Ctrl+letter key as ⌃ and its letter, as the collapsed step does (editor-1)", () => {
    expect(escapeMacroStepData("\x03")).toBe("⌃C");
    expect(escapeMacroStepData("\x01\x1a")).toBe("⌃A⌃Z");
    // The glyph typed as itself stays itself.
    expect(escapeMacroStepData("⌃")).toBe("\\⌃");
  });

  it("uses \\xHH for every other control character, so no raw control chars remain", () => {
    expect(escapeMacroStepData("\x7f")).toBe("\\x7f");
    expect(escapeMacroStepData("\x00")).toBe("\\x00");
    // eslint-disable-next-line no-control-regex
    expect(/[\x00-\x1f\x7f]/.test(escapeMacroStepData("\x01\x02\x1b\r\n\x7f"))).toBe(false);
  });
});

describe("parseMacroStepText", () => {
  it("decodes each escape into the raw input", () => {
    expect(parseMacroStepText("ls -la\\r")).toEqual({ ok: true, data: "ls -la\r" });
    expect(parseMacroStepText("\\e[A\\t\\n")).toEqual({ ok: true, data: "\x1b[A\t\n" });
    expect(parseMacroStepText("\\x03\\x7F")).toEqual({ ok: true, data: "\x03\x7f" });
    expect(parseMacroStepText("a\\\\b")).toEqual({ ok: true, data: "a\\b" });
  });

  it("reads a glyph as its key, and an escaped one as the character itself (A-030)", () => {
    expect(parseMacroStepText("ls⏎⇥⎋")).toEqual({ ok: true, data: "ls\r\t\x1b" });
    expect(parseMacroStepText("\\⏎\\⇥\\⎋")).toEqual({ ok: true, data: "⏎⇥⎋" });
    expect(parseMacroStepText("⌃C⌃d")).toEqual({ ok: true, data: "\x03\x04" });
    expect(parseMacroStepText("\\⌃C")).toEqual({ ok: true, data: "⌃C" });
    for (const data of ["⏎", "a⇥\t⎋\x1b\\⏎\r", "\\⏎"]) {
      expect(parseMacroStepText(escapeMacroStepData(data))).toEqual({ ok: true, data });
    }
  });

  it("rejects an unknown escape", () => {
    const r = parseMacroStepText("echo \\q");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("\\q");
  });

  it("rejects a malformed hex escape", () => {
    expect(parseMacroStepText("\\x4").ok).toBe(false);
    expect(parseMacroStepText("\\xZZ").ok).toBe(false);
  });

  it("rejects a trailing backslash", () => {
    expect(parseMacroStepText("abc\\").ok).toBe(false);
  });

  it("is the exact inverse of escapeMacroStepData for every recorded input", () => {
    const samples = [
      "",
      "ls\r",
      "\x1b[1;5A",
      "C:\\Users\\me\r\n",
      "literal \\r text",
      "\\x41",
      "héllo ✓ 😀",
      "\x7f\x7f\x03\x04",
    ];
    // Plus every single code unit 0x00–0xff.
    for (let c = 0; c <= 0xff; c++) samples.push(String.fromCharCode(c));
    for (const data of samples) {
      expect(parseMacroStepText(escapeMacroStepData(data))).toEqual({ ok: true, data });
    }
  });
});

describe("keyTokens (#6212)", () => {
  const names = (data: string) =>
    keyTokens(data).map((t) => (t.kind === "key" ? `[${t.name}]` : t.text));

  it("names every key without a letter, never as a glyph or an escape", () => {
    expect(names("ls -la\r")).toEqual(["ls -la", "[Enter]"]);
    expect(names("\x03\t\x1b\x7f\n")).toEqual([
      "[Ctrl+C]",
      "[Tab]",
      "[Esc]",
      "[Backspace]",
      "[Line feed]",
    ]);
    expect(names("\x00\x1d")).toEqual(["[Ctrl+@]", "[Ctrl+]]"]);
  });

  it("reads a key sequence as one key, the longest first", () => {
    expect(names("\x1b[Aq\x1b[15~\x1b[3~")).toEqual(["[↑]", "q", "[F5]", "[Delete]"]);
    expect(keyTokens("\x1b[A")[0]).toEqual({ kind: "key", name: "↑", spoken: "Arrow up" });
    // An ESC that starts no known key is Esc, then its text.
    expect(names("\x1b[Z")).toEqual(["[Esc]", "[Z"]);
  });

  it("keeps printable text as it is, glyphs included", () => {
    expect(names("echo ⏎ ✓")).toEqual(["echo ⏎ ✓"]);
    expect(keyTokens("")).toEqual([]);
  });
});
