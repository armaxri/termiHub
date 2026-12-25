import { describe, it, expect } from "vitest";
import { fileLocation, isFileGoneFailure } from "./externalChange";

describe("fileLocation (#8663)", () => {
  it("says disk for a local file", () => {
    expect(fileLocation(false, "build.example.com")).toEqual({ on: "on disk", from: "disk" });
  });

  it("names the host for a remote file", () => {
    expect(fileLocation(true, "build.example.com")).toEqual({
      on: "on build.example.com",
      from: "build.example.com",
    });
  });

  it("falls back to the server when the host is unknown", () => {
    expect(fileLocation(true, null)).toEqual({ on: "on the server", from: "the server" });
  });
});

describe("isFileGoneFailure (#8663)", () => {
  it("is true for the typed not_found code", () => {
    expect(isFileGoneFailure({ code: "not_found", message: "Not found: /a" })).toBe(true);
    expect(isFileGoneFailure("[thub-code:not_found] File not found: /a")).toBe(true);
  });

  it("is false for any other failure", () => {
    expect(isFileGoneFailure({ code: "permission_denied", message: "Permission denied" })).toBe(
      false
    );
    expect(isFileGoneFailure(new Error("channel closed"))).toBe(false);
  });
});
