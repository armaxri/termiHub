import { describe, it, expect } from "vitest";
import { failureListText, failureReasonLine, parseNamedFailure } from "./failureList";

const f = (name: string, reason = "permission denied") => ({ name, reason });

describe("failureListText (#7197)", () => {
  it("says a short list sharing one reason once", () => {
    expect(failureListText([f("web1"), f("web2"), f("db")])).toEqual({
      list: "web1, web2, db (permission denied)",
    });
  });

  it("gives each its own reason when they differ", () => {
    expect(failureListText([f("web1", "disk full"), f("db")])).toEqual({
      list: "web1 (disk full), db (permission denied)",
    });
  });

  it("names a failure without a reason alone", () => {
    expect(failureListText([f("web1", "")]).list).toBe("web1");
  });

  it("names the first three of a longer list and puts every one behind Details", () => {
    const failures = [f("a"), f("b", "disk full"), f("c"), f("d"), f("e")];
    expect(failureListText(failures)).toEqual({
      list: "a, b, c and 2 more",
      details: [
        "a: permission denied",
        "b: disk full",
        "c: permission denied",
        "d: permission denied",
        "e: permission denied",
      ],
    });
  });

  it("moves reasons too long for one line behind Details", () => {
    const long = "x".repeat(200);
    const text = failureListText([f("web1", long), f("db")]);
    expect(text.list).toBe("web1, db");
    expect(text.details).toEqual([`web1: ${long}`, "db: permission denied"]);
  });
});

describe("parseNamedFailure", () => {
  it("splits a backend '<id>: <reason>' line at the first ': '", () => {
    expect(parseNamedFailure("ssh-ed25519@22:host: fingerprint changed")).toEqual({
      name: "ssh-ed25519@22:host",
      reason: "fingerprint changed",
    });
  });

  it("keeps a line without a reason as the name", () => {
    expect(parseNamedFailure("rsa2@22:host")).toEqual({ name: "rsa2@22:host", reason: "" });
  });
});

describe("failureReasonLine", () => {
  it("is the first line of the error's human message", () => {
    expect(failureReasonLine(new Error("disk full\nat line 3"))).toBe("disk full");
    expect(failureReasonLine("read-only")).toBe("read-only");
  });
});
