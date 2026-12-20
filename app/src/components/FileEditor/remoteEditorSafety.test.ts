import { describe, it, expect } from "vitest";

import {
  connectionLostReason,
  describeEditorFailure,
  hostFromLabel,
  remoteLinkAttention,
  remoteLinkFromLifecycle,
  remoteStatChanged,
  type FailureContext,
} from "./remoteEditorSafety";
import { permanentFailureHint } from "@/utils/permanentFailureHint";

const UP = {
  reconnecting: false,
  disconnectError: undefined,
  sessionLost: false,
  exited: false,
  filesOnly: false,
};
const REMOTE: FailureContext = { remote: true, link: "up", host: "build.example.com" };

describe("remoteLinkFromLifecycle (#7097)", () => {
  it("maps the projected lifecycle to the connection-state words", () => {
    expect(remoteLinkFromLifecycle(UP)).toBe("up");
    expect(remoteLinkFromLifecycle({ ...UP, reconnecting: true })).toBe("reconnecting");
    expect(remoteLinkFromLifecycle({ ...UP, disconnectError: "timed out" })).toBe("failed");
    expect(remoteLinkFromLifecycle({ ...UP, sessionLost: true })).toBe("ended");
    expect(remoteLinkFromLifecycle({ ...UP, exited: true })).toBe("ended");
  });

  it("keeps a files-only session up", () => {
    expect(remoteLinkFromLifecycle({ ...UP, exited: true, filesOnly: true })).toBe("up");
  });
});

describe("remoteLinkAttention (#7097)", () => {
  it("uses the attention tones: amber while reconnecting, red once gone", () => {
    expect(remoteLinkAttention("up")).toBeNull();
    expect(remoteLinkAttention("reconnecting")).toEqual({
      tone: "notice",
      label: "Reconnecting…",
    });
    expect(remoteLinkAttention("failed")).toEqual({ tone: "error", label: "Connection failed" });
    expect(remoteLinkAttention("ended")).toEqual({ tone: "error", label: "Session ended" });
  });
});

describe("hostFromLabel", () => {
  it("takes the host out of user@host:port", () => {
    expect(hostFromLabel("root@build.example.com:22")).toBe("build.example.com");
    expect(hostFromLabel("build.example.com")).toBe("build.example.com");
    expect(hostFromLabel(null)).toBeNull();
  });
});

describe("describeEditorFailure (#7097)", () => {
  it("titles every failure Couldn't <verb> <file>, never with the raw error", () => {
    for (const verb of ["save", "open", "reload"]) {
      const failure = describeEditorFailure(verb, "app.conf", new Error("boom"), REMOTE);
      expect(failure.title).toBe(`Couldn't ${verb} app.conf`);
      expect(failure.title).not.toMatch(/boom|Failed|Could not/);
      expect(failure.reason).toBe("boom");
      expect(failure.verb).toBe(verb);
    }
  });

  it("names the connection for a lost link, by text or by typed code", () => {
    for (const err of [
      "channel closed",
      "Session not found: sess-1",
      "broken pipe",
      { code: "connection_lost", message: "gone" },
    ]) {
      const failure = describeEditorFailure("save", "app.conf", err, REMOTE);
      expect(failure.reason).toBe("The connection to build.example.com was lost.");
      expect(failure.connectionLost).toBe(true);
    }
  });

  it("blames the connection whenever the link is down", () => {
    const failure = describeEditorFailure("save", "a", new Error("weird"), {
      ...REMOTE,
      link: "reconnecting",
    });
    expect(failure.connectionLost).toBe(true);
  });

  it("does not blame a connection for a local file", () => {
    const failure = describeEditorFailure("save", "a", new Error("broken pipe"), {
      remote: false,
      link: "up",
      host: null,
    });
    expect(failure.connectionLost).toBe(false);
    expect(failure.reason).toBe("broken pipe");
  });

  it("explains a permission refusal", () => {
    const failure = describeEditorFailure("save", "a", new Error("EACCES"), REMOTE);
    expect(failure.permission).toBe(true);
    expect(failure.reason).toMatch(/^Permission denied/);
  });

  it("names the access the verb needed: write for a save, read for open and reload (#8313)", () => {
    const err = new Error("Permission denied");
    expect(describeEditorFailure("save", "a", err, REMOTE).reason).toBe(
      "Permission denied: you don't have write access to this file."
    );
    for (const verb of ["open", "reload"]) {
      expect(describeEditorFailure(verb, "a", err, REMOTE).reason).toBe(
        "Permission denied: you don't have read access to this file."
      );
    }
  });

  it("says Retry won't help for a permanent failure, and not for a lost link (#8313)", () => {
    const denied = describeEditorFailure("open", "a", new Error("EACCES"), REMOTE);
    expect(denied.hint).toBe("Retry won't help until the permissions allow it.");
    const full = describeEditorFailure("save", "a", new Error("No space left on device"), REMOTE);
    expect(full.hint).toBe("Retry won't help until there is free space.");
    const lost = describeEditorFailure("save", "a", new Error("broken pipe"), REMOTE);
    expect(lost.hint).toBeNull();
    const odd = describeEditorFailure("save", "a", new Error("boom"), REMOTE);
    expect(odd.hint).toBeNull();
  });

  it("takes the hint wording from the shared permanentFailureHint, as the transfer queue does", () => {
    for (const text of ["No space left on device", "No such file or directory", "Disk full"]) {
      const failure = describeEditorFailure("save", "a", new Error(text), REMOTE);
      expect(failure.hint).not.toBeNull();
      expect(failure.hint).toBe(permanentFailureHint(text));
    }
    // A refusal known only by its code still gets the shared permission hint.
    const coded = describeEditorFailure(
      "save",
      "a",
      { code: "permission_denied", message: "nope" },
      REMOTE
    );
    expect(coded.permission).toBe(true);
    expect(permanentFailureHint("nope")).toBeNull();
    expect(coded.hint).toBe(permanentFailureHint("nope", { permission: true }));
  });

  it("says the server when the host is unknown", () => {
    expect(connectionLostReason(null)).toBe("The connection to the server was lost.");
  });
});

describe("remoteStatChanged (#7097)", () => {
  const base = { modified: "t0", size: 10 };
  it("flags a moved mtime or size", () => {
    expect(remoteStatChanged(base, { modified: "t1", size: 10 })).toBe(true);
    expect(remoteStatChanged(base, { modified: "t0", size: 11 })).toBe(true);
    expect(remoteStatChanged(base, { ...base })).toBe(false);
  });
  it("never flags without a baseline", () => {
    expect(remoteStatChanged(null, base)).toBe(false);
  });
});
