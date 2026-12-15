import { describe, it, expect } from "vitest";
import { parseCliArgs } from "./cli-args.mjs";

const options = {
  repo: { type: "string" },
  branch: { type: "string", multiple: true },
  strict: { type: "boolean" },
  help: { type: "boolean", short: "h" },
};
const messages = {
  unknown: (arg) => `unknown argument: ${arg}`,
  missingValue: (flag) => `${flag} needs a value`,
};
const parse = (argv, extra = {}) => parseCliArgs(argv, { options, ...messages, ...extra });

describe("parseCliArgs", () => {
  it("parses string, boolean, short and repeated options", () => {
    const { values, positionals } = parse([
      "--repo",
      "a/b",
      "--branch",
      "main",
      "--branch=develop",
      "--strict",
      "-h",
    ]);
    expect(values).toEqual({
      repo: "a/b",
      branch: ["main", "develop"],
      strict: true,
      help: true,
    });
    expect(positionals).toEqual([]);
  });

  it("accepts --flag=value, including a value that starts with a dash", () => {
    expect(parse(["--repo=x/y"]).values.repo).toBe("x/y");
    expect(parse(["--repo=-x"]).values.repo).toBe("-x");
  });

  it("keeps the last value of a repeated single-value option", () => {
    expect(parse(["--repo", "a", "--repo", "b"]).values.repo).toBe("b");
  });

  it("reports an unknown flag with the caller's wording and the raw token", () => {
    expect(() => parse(["--nope"])).toThrow("unknown argument: --nope");
    expect(() => parse(["--nope=1"])).toThrow("unknown argument: --nope=1");
    expect(() => parse(["-x"])).toThrow("unknown argument: -x");
  });

  it("rejects a value on a boolean flag as an unknown argument", () => {
    expect(() => parse(["--strict=yes"])).toThrow("unknown argument: --strict=yes");
  });

  it("reports a missing value, also when the next token is a flag", () => {
    expect(() => parse(["--repo"])).toThrow("--repo needs a value");
    expect(() => parse(["--repo", "--strict"])).toThrow("--repo needs a value");
  });

  it("falls back to the unknown wording when no missingValue is given", () => {
    expect(() => parseCliArgs(["--repo"], { options, unknown: messages.unknown })).toThrow(
      "unknown argument: --repo"
    );
  });

  it("rejects positionals and a bare -- unless positionals are allowed", () => {
    expect(() => parse(["extra"])).toThrow("unknown argument: extra");
    expect(() => parse(["--"])).toThrow("unknown argument: --");
    expect(parse(["a", "--strict", "b"], { allowPositionals: true }).positionals).toEqual([
      "a",
      "b",
    ]);
  });

  it("skips unknown flags when allowUnknown is set", () => {
    const { values, positionals } = parse(["--nope", "--repo", "a"], {
      allowUnknown: true,
      allowPositionals: true,
    });
    expect(values.repo).toBe("a");
    expect(positionals).toEqual([]);
  });

  it("skips an unknown flag's value like a --key value loop when allowUnknown is set", () => {
    const { values, positionals } = parse(["--other", "v", "--repo", "a", "--x=1", "pos"], {
      allowUnknown: true,
      allowPositionals: true,
    });
    expect(values.repo).toBe("a");
    expect(positionals).toEqual(["pos"]);
    expect(() => parse(["--other", "v", "stray"], { allowUnknown: true })).toThrow(
      "unknown argument: stray"
    );
  });

  it("returns the tokens in argv order", () => {
    const { tokens } = parse(["--strict", "--repo", "a"]);
    expect(tokens.map((t) => t.name)).toEqual(["strict", "repo"]);
  });

  it("does not treat inherited object keys as options", () => {
    expect(() => parse(["--toString"])).toThrow("unknown argument: --toString");
  });
});
