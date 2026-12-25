import { describe, expect, it } from "vitest";

import {
  BINARY_SNIFF_BYTES,
  detectLineEndings,
  dominantLineEnding,
  hasBinaryExtension,
  looksBinary,
  probeFileBytes,
  textForDisk,
} from "./fileTextProbe";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("probeFileBytes", () => {
  it("opens plain UTF-8 as editable text", () => {
    expect(probeFileBytes(utf8("gruß: 🌍\n"))).toEqual({
      kind: "text",
      text: "gruß: 🌍\n",
      encoding: "UTF-8",
      bom: false,
      editable: true,
      lineEndings: "LF",
    });
  });

  it("opens an empty file as editable text", () => {
    const probed = probeFileBytes(new Uint8Array());
    expect(probed).toMatchObject({ kind: "text", text: "", editable: true, lineEndings: "none" });
  });

  it("records a UTF-8 byte order mark and strips it from the text", () => {
    const probed = probeFileBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("a\r\nb\r\n")]));
    expect(probed).toEqual({
      kind: "text",
      text: "a\r\nb\r\n",
      encoding: "UTF-8 with BOM",
      bom: true,
      editable: true,
      lineEndings: "CRLF",
    });
  });

  it("calls a file with a NUL byte binary", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    expect(probeFileBytes(png)).toEqual({ kind: "binary" });
  });

  it("calls a file binary when a NUL byte appears late in the sniffed window", () => {
    const bytes = new Uint8Array(BINARY_SNIFF_BYTES).fill(0x61);
    bytes[BINARY_SNIFF_BYTES - 1] = 0x00;
    expect(probeFileBytes(bytes)).toEqual({ kind: "binary" });
  });

  it("calls invalid UTF-8 with many control bytes binary", () => {
    const bytes = new Uint8Array(200);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 3 === 0 ? 0x01 : 0xc3 + (i % 7);
    expect(probeFileBytes(bytes)).toEqual({ kind: "binary" });
  });

  it("opens Latin-1 text read-only as Windows-1252, never as replacement characters", () => {
    // "café\n" in Latin-1: é is the lone byte 0xE9, not valid UTF-8.
    const probed = probeFileBytes(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    expect(probed).toEqual({
      kind: "text",
      text: "café\n",
      encoding: "Windows-1252",
      bom: false,
      editable: false,
      lineEndings: "LF",
    });
    expect(probed.kind === "text" && probed.text).not.toContain("�");
  });

  it("opens UTF-16 LE text with a BOM read-only, not as binary", () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00, 0x0a, 0x00]);
    expect(probeFileBytes(bytes)).toMatchObject({
      kind: "text",
      text: "hi\n",
      encoding: "UTF-16 LE",
      editable: false,
    });
  });

  it("opens UTF-16 BE text with a BOM read-only", () => {
    const bytes = new Uint8Array([0xfe, 0xff, 0x00, 0x68, 0x00, 0x69]);
    expect(probeFileBytes(bytes)).toMatchObject({
      kind: "text",
      text: "hi",
      encoding: "UTF-16 BE",
      editable: false,
    });
  });

  it("reports mixed line endings", () => {
    expect(probeFileBytes(utf8("a\r\nb\nc\r\n"))).toMatchObject({ lineEndings: "mixed" });
  });
});

describe("looksBinary", () => {
  it("does not flag text with tabs, escapes and form feeds", () => {
    expect(looksBinary(utf8("a\tb\x1b[31mred\x1b[0m\f\n"))).toBe(false);
  });

  it("does not flag an empty file", () => {
    expect(looksBinary(new Uint8Array())).toBe(false);
  });
});

describe("line endings", () => {
  it("names one kind, both, or none", () => {
    expect(detectLineEndings("a\nb\n")).toBe("LF");
    expect(detectLineEndings("a\r\nb\r\n")).toBe("CRLF");
    expect(detectLineEndings("a\r\nb\n")).toBe("mixed");
    expect(detectLineEndings("one line")).toBe("none");
  });

  it("picks the ending most lines use, as Monaco does", () => {
    expect(dominantLineEnding("a\r\nb\r\nc\n")).toBe("CRLF");
    expect(dominantLineEnding("a\r\nb\nc\n")).toBe("LF");
    expect(dominantLineEnding("a\r\nb\n")).toBe("LF");
  });
});

describe("textForDisk", () => {
  it("puts the byte order mark back so the bytes round-trip", () => {
    const original = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("x = 1\r\n")]);
    const probed = probeFileBytes(original);
    if (probed.kind !== "text") throw new Error("expected text");
    expect(Array.from(new TextEncoder().encode(textForDisk(probed.text, probed.bom)))).toEqual(
      Array.from(original)
    );
  });

  it("leaves a file without a BOM unchanged", () => {
    expect(textForDisk("plain\n", false)).toBe("plain\n");
  });

  it("never doubles a BOM that is already there", () => {
    expect(textForDisk("﻿a", true)).toBe("﻿a");
  });
});

describe("hasBinaryExtension", () => {
  it("knows images, archives and executables, in any case", () => {
    expect(hasBinaryExtension("logo.png")).toBe(true);
    expect(hasBinaryExtension("backup.TAR.GZ")).toBe(true);
    expect(hasBinaryExtension("setup.exe")).toBe(true);
  });

  it("leaves text files, dotfiles and names without an extension to the editor", () => {
    expect(hasBinaryExtension("nginx.conf")).toBe(false);
    expect(hasBinaryExtension(".bashrc")).toBe(false);
    expect(hasBinaryExtension("Makefile")).toBe(false);
    expect(hasBinaryExtension("trailing.")).toBe(false);
  });
});
