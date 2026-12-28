import { describe, expect, it } from "vitest";

import { describeFileOpFailure } from "./fileOpError";
import {
  describeTransferFailure,
  transferFailureKind,
  transferRetryAdvice,
} from "./transferFailure";

describe("describeTransferFailure (#9130)", () => {
  const raw = "Permission denied (os error 13) while opening /Users/a/very/long/path/report.pdf";

  it("words each typed cause with the file browser's reasons", () => {
    const cases = [
      ["permission_denied", "you don't have permission"],
      ["not_found", "it no longer exists"],
      ["disk_full", "the disk is full"],
      ["connection_lost", "the connection was lost"],
    ] as const;
    for (const [errorCode, reason] of cases) {
      const failure = describeTransferFailure({
        direction: "download",
        name: "report.pdf",
        error: raw,
        errorCode,
        errorSide: "local",
      });
      expect(failure.title).toBe(`Couldn't save “report.pdf” on this computer: ${reason}.`);
      expect(failure.detail).toBe(raw);
    }
  });

  it("shares the file browser's wording for the same cause", () => {
    const err = { code: "disk_full", message: raw };
    const browser = describeFileOpFailure("save", "report.pdf", err);
    const transfer = describeTransferFailure({
      direction: "upload",
      name: "report.pdf",
      error: raw,
      errorCode: "disk_full",
    });
    expect(transfer.kind).toBe(browser.kind);
    expect(transfer.title.endsWith(": the disk is full.")).toBe(true);
    expect(browser.title.endsWith(": the disk is full.")).toBe(true);
  });

  it("names the end that failed by direction", () => {
    const word = (direction: "download" | "upload", errorSide: "local" | "remote") =>
      describeTransferFailure(
        { direction, name: "a.txt", error: "x", errorCode: "permission_denied", errorSide },
        { host: "build" }
      ).title;
    expect(word("download", "local")).toMatch(/^Couldn't save “a\.txt” on this computer:/);
    expect(word("download", "remote")).toMatch(/^Couldn't read “a\.txt” on build:/);
    expect(word("upload", "remote")).toMatch(/^Couldn't save “a\.txt” on build:/);
    expect(word("upload", "local")).toMatch(/^Couldn't read “a\.txt” on this computer:/);
  });

  it("says the server when the host is unknown, and copy for a local copy", () => {
    const remote = describeTransferFailure({
      direction: "upload",
      name: "a.txt",
      error: "x",
      errorCode: "disk_full",
      errorSide: "remote",
    });
    expect(remote.title).toBe("Couldn't save “a.txt” on the server: the disk is full.");
    const copy = describeTransferFailure(
      {
        direction: "upload",
        name: "a.txt",
        error: "x",
        errorCode: "disk_full",
        errorSide: "local",
      },
      { localCopy: true }
    );
    expect(copy.title).toBe("Couldn't copy “a.txt”: the disk is full.");
  });

  it("keeps the engine's words for a failure with no code", () => {
    const failure = describeTransferFailure({
      direction: "download",
      name: "a.txt",
      error: "SSH error: boom",
    });
    expect(failure.kind).toBe("other");
    expect(failure.detail).toBe("SSH error: boom");
    expect(transferFailureKind({})).toBe("other");
    expect(transferFailureKind({ errorCode: "not_found" })).toBe("not_found");
  });
});

describe("transferRetryAdvice (#9743)", () => {
  it("lets Retry try a transient cause", () => {
    expect(transferRetryAdvice({ error: "link dropped", errorCode: "connection_lost" })).toEqual({
      kind: "retry",
    });
  });

  it("says what must change first for a cause Retry cannot fix", () => {
    expect(transferRetryAdvice({ error: "os error 13", errorCode: "permission_denied" })).toEqual({
      kind: "fix-first",
      hint: "Retry won't help until the permissions allow it.",
    });
    expect(transferRetryAdvice({ error: "x", errorCode: "disk_full" })).toEqual({
      kind: "fix-first",
      hint: "Retry won't help until there is free space.",
    });
  });

  it("reads the text only when the cause is untyped", () => {
    expect(transferRetryAdvice({ error: "No such file" })).toMatchObject({ kind: "fix-first" });
    expect(transferRetryAdvice({ error: "No such file", errorCode: "timeout" })).toEqual({
      kind: "retry",
    });
  });

  it("lets Retry try a failure that carries no reason", () => {
    expect(transferRetryAdvice({ error: "" })).toEqual({ kind: "retry" });
    expect(transferRetryAdvice({ error: null })).toEqual({ kind: "retry" });
    expect(transferRetryAdvice({})).toEqual({ kind: "retry" });
  });
});
