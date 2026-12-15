/**
 * A marker written into a resumed session's scrollback (#7484): the replayed
 * buffer ends on the shell's prompt, so the marker goes on its own line above
 * that prompt and the cursor returns to where the shell left it. Driven against
 * the real `@xterm/xterm`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Terminal as XTerm } from "@xterm/xterm";
import { markerAbovePrompt, writeMarkerAbovePrompt } from "./markerLine";

function write(term: XTerm, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, () => resolve()));
}

/** The non-empty rows of the buffer, trimmed on the right. */
function rows(term: XTerm): string[] {
  const buf = term.buffer.active;
  const out: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    out.push((buf.getLine(i)?.translateToString(true) ?? "").trimEnd());
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

describe("writeMarkerAbovePrompt (#7484)", () => {
  let term: XTerm;
  let host: HTMLDivElement;

  beforeEach(() => {
    term = new XTerm({ cols: 40, rows: 5, scrollback: 100, allowProposedApi: true });
    host = document.createElement("div");
    document.body.appendChild(host);
    term.open(host);
  });

  afterEach(() => {
    term.dispose();
    host.remove();
  });

  it("puts the marker above the prompt and keeps the cursor after the prompt", async () => {
    await write(term, "$ echo hi\r\nhi\r\n$ ");
    writeMarkerAbovePrompt(term, "— resumed —");
    await write(term, "echo next");

    expect(rows(term)).toEqual(["$ echo hi", "hi", "— resumed —", "$ echo next"]);
  });

  it("works when the prompt sits on the last screen row", async () => {
    await write(term, "a\r\nb\r\nc\r\nd\r\n$ ");
    expect(term.buffer.active.cursorY).toBe(term.rows - 1);
    writeMarkerAbovePrompt(term, "— resumed —");
    await write(term, "ls");

    expect(rows(term)).toEqual(["a", "b", "c", "d", "— resumed —", "$ ls"]);
  });

  it("puts the marker on its own line when the cursor is on an empty line", async () => {
    await write(term, "done\r\n");
    writeMarkerAbovePrompt(term, "— resumed —");
    await write(term, "$ ");

    expect(rows(term)).toEqual(["done", "— resumed —", "$"]);
  });

  it("works on an empty screen", async () => {
    writeMarkerAbovePrompt(term, "— resumed —");
    await write(term, "$ x");

    expect(rows(term)).toEqual(["— resumed —", "$ x"]);
  });

  it("cuts a marker wider than the terminal so it cannot wrap onto the prompt", async () => {
    await write(term, "$ ");
    writeMarkerAbovePrompt(term, "x".repeat(60));
    await write(term, "y");

    expect(rows(term)).toEqual(["x".repeat(40), "$ y"]);
  });

  it("writes the marker dim", () => {
    expect(markerAbovePrompt("m")).toContain("\x1b[90mm\x1b[0m");
  });
});
