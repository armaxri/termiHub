import { describe, expect, it } from "vitest";

import { breakAtJoints } from "./breakAtJoints";

describe("breakAtJoints (#6392)", () => {
  it("breaks a path after each separator", () => {
    expect(breakAtJoints("/var/log/kube-exec")).toEqual(["/var/", "log/", "kube-", "exec"]);
  });

  it("breaks a host after each dot and hyphen", () => {
    expect(breakAtJoints("agent-down.example.com")).toEqual(["agent-", "down.", "example.", "com"]);
  });

  it("treats a run of joints as one joint", () => {
    expect(breakAtJoints("https://example.com/a")).toEqual(["https://", "example.", "com/", "a"]);
  });

  it("breaks after every joint kind", () => {
    expect(breakAtJoints("a/b\\c-d_e.f:g@h")).toEqual([
      "a/",
      "b\\",
      "c-",
      "d_",
      "e.",
      "f:",
      "g@",
      "h",
    ]);
  });

  it("keeps a port with its host (#8420)", () => {
    expect(breakAtJoints("agent-lab.example.com:15432")).toEqual([
      "agent-",
      "lab.",
      "example.",
      "com:15432",
    ]);
    expect(breakAtJoints("http://localhost:8080/files")).toEqual([
      "http://",
      "localhost:8080/",
      "files",
    ]);
    expect(breakAtJoints("Reach db:5432 through Build Box")).toEqual([
      "Reach db:5432 through Build Box",
    ]);
    // Not a port: letters, or more than five digits, still break after the colon.
    expect(breakAtJoints("a:b")).toEqual(["a:", "b"]);
    expect(breakAtJoints("id:1234567")).toEqual(["id:", "1234567"]);
  });

  it("keeps a Windows drive with its separator", () => {
    expect(breakAtJoints("C:\\Users\\admin")).toEqual(["C:\\", "Users\\", "admin"]);
  });

  it("never breaks inside a plain word", () => {
    expect(breakAtJoints("unreachable")).toEqual(["unreachable"]);
    expect(breakAtJoints("Could not reach the server")).toEqual(["Could not reach the server"]);
    expect(breakAtJoints("")).toEqual([""]);
  });

  it("does not break after a joint that starts or ends a word", () => {
    expect(breakAtJoints("/var")).toEqual(["/var"]);
    expect(breakAtJoints("reach host.")).toEqual(["reach host."]);
    expect(breakAtJoints("see -v or ./run")).toEqual(["see -v or ./run"]);
    expect(breakAtJoints("ends with dash- here")).toEqual(["ends with dash- here"]);
  });

  it("breaks tokens inside a sentence only at their joints", () => {
    expect(breakAtJoints("Could not reach agent-down.example.com.")).toEqual([
      "Could not reach agent-",
      "down.",
      "example.",
      "com.",
    ]);
  });

  it("is lossless and idempotent", () => {
    for (const text of [
      "/var/log/kube-exec-with-a-long-folder-name",
      "https://downloads.example.com/releases/v1.2.3/termihub_1.2.3_amd64.deb",
      "user@build-host.internal:2222",
      "C:\\Program Files\\termiHub\\plugins",
      "plain words only",
    ]) {
      const pieces = breakAtJoints(text);
      expect(pieces.join("")).toBe(text);
      expect(breakAtJoints(pieces.join(""))).toEqual(pieces);
      for (const piece of pieces) expect(breakAtJoints(piece)).toEqual([piece]);
    }
  });
});
