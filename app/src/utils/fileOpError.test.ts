import { describe, it, expect } from "vitest";

import {
  describeFileOpFailure,
  fileOpFailureKind,
  hasSeparateDetail,
  listingFailureMessage,
} from "./fileOpError";
import { isAlreadyExistsError } from "./fileDragMove";

/** The IPC envelope a typed file-operation failure rejects with (#6592). */
const envelope = (code: string, message: string) => ({ code, message, details: null });

describe("fileOpError (#6592)", () => {
  it("maps each typed code to its kind", () => {
    const cases: [string, string][] = [
      ["not_found", "not_found"],
      ["permission_denied", "permission_denied"],
      ["already_exists", "already_exists"],
      ["is_directory", "is_directory"],
      ["too_large", "too_large"],
      ["disk_full", "disk_full"],
      ["connection_lost", "connection_lost"],
      ["agent_transport_closed", "agent_reconnecting"],
      ["timeout", "timeout"],
      ["agent_timeout", "timeout"],
      ["not_supported", "not_supported"],
      ["file_operation_failed", "other"],
      ["remote_error", "other"],
    ];
    for (const [code, kind] of cases) {
      expect(fileOpFailureKind(envelope(code, "x")), code).toBe(kind);
    }
    expect(fileOpFailureKind(new Error("plain"))).toBe("other");
  });

  it('titles every kind "Couldn\'t <action> …" (the error toast rule, #7012)', () => {
    // FileBrowser raises failure.title as its toast title; the error toast guard
    // (errorToastCopy.test.ts, CHECKED_TITLES) relies on this test.
    const errors: unknown[] = [
      ...[
        "not_found",
        "permission_denied",
        "already_exists",
        "is_directory",
        "too_large",
        "disk_full",
        "connection_lost",
        "agent_transport_closed",
        "timeout",
        "not_supported",
        "remote_error",
      ].map((code) => envelope(code, "server words")),
      new Error("plain"),
      envelope("remote_error", ""),
    ];
    const actions = [
      "delete",
      "rename",
      "change permissions for",
      "change the owner of",
      "create symlink",
      "create folder",
      "create file",
    ];
    for (const action of actions) {
      for (const err of errors) {
        const { title } = describeFileOpFailure(action, "a.txt", err);
        expect(title.startsWith(`Couldn't ${action} “a.txt”`), title).toBe(true);
        expect(title).not.toMatch(/^(Failed to|Could not)\b/);
      }
    }
  });

  it("words the title from the operation, the name and the cause", () => {
    const failure = describeFileOpFailure(
      "delete",
      "a.txt",
      envelope("permission_denied", "Permission denied: /srv/a.txt")
    );
    expect(failure).toEqual({
      kind: "permission_denied",
      title: "Couldn't delete “a.txt”: you don't have permission.",
      detail: "Permission denied: /srv/a.txt",
    });
    expect(describeFileOpFailure("delete", "a.txt", envelope("disk_full", "full")).title).toBe(
      "Couldn't delete “a.txt”: the disk is full."
    );
  });

  it("words a change the reconnecting agent refused, without the raw agent error (#7346)", () => {
    const refused = envelope(
      "agent_transport_closed",
      "Remote agent error: The agent is reconnecting, so the request was not sent. Try again once the agent is connected."
    );
    const failure = describeFileOpFailure("delete", "a.txt", refused);
    expect(failure).toEqual({
      kind: "agent_reconnecting",
      title: "Couldn't delete “a.txt”: the agent is reconnecting.",
      detail: "Try again once the agent is connected.",
    });
    expect(hasSeparateDetail(failure)).toBe(true);
    expect(listingFailureMessage(refused)).toBe(
      "Couldn't open this folder: the agent is reconnecting. Try again once the agent is connected."
    );
    // A link that dropped under the request is the same state for the user.
    expect(
      describeFileOpFailure("rename", "a.txt", envelope("agent_transport_closed", "lost")).title
    ).not.toContain("Remote agent error");
  });

  it("keeps an untyped failure's words as the detail", () => {
    const failure = describeFileOpFailure("rename", "a.txt", new Error("odd failure"));
    expect(failure.title).toBe("Couldn't rename “a.txt”: odd failure");
    expect(failure.detail).toBe("odd failure");
  });

  it("words a failed listing as one line", () => {
    expect(listingFailureMessage(envelope("connection_lost", "SFTP not connected"))).toBe(
      "Couldn't open this folder: the connection was lost. SFTP not connected"
    );
    expect(listingFailureMessage(new Error("denied"))).toBe("Couldn't open this folder: denied");
  });

  it("names the folder a failed listing tried to open (#8804)", () => {
    expect(
      listingFailureMessage(envelope("permission_denied", "Permission denied"), "/srv/secret")
    ).toBe("Couldn't open “secret”: you don't have permission. Permission denied");
    expect(listingFailureMessage(new Error("denied"), "C:/Users/me/")).toBe(
      "Couldn't open “me”: denied"
    );
    expect(listingFailureMessage(envelope("too_large", "120000 entries"), "/var/log")).toBe(
      "Couldn't open “log”: it has too many entries to list here. 120000 entries"
    );
    // A root has no name: it is shown whole.
    expect(listingFailureMessage(envelope("not_found", "gone"), "/")).toBe(
      "Couldn't open “/”: it no longer exists. gone"
    );
  });

  it("words a folder too large to list by its entries, not as a file (#7724)", () => {
    const message = listingFailureMessage(
      envelope("too_large", "folder too large to list: 120000 entries")
    );
    expect(message).toBe(
      "Couldn't open this folder: it has too many entries to list here. " +
        "folder too large to list: 120000 entries"
    );
    expect(message).not.toContain("file is too large");
  });

  it("hands a typed already-exists refusal to the conflict prompt", () => {
    expect(isAlreadyExistsError(envelope("already_exists", "/srv/a.txt"))).toBe(true);
    expect(isAlreadyExistsError(envelope("permission_denied", "/srv/a.txt"))).toBe(false);
  });
});
