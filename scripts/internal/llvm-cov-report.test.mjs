import { describe, it, expect } from "vitest";
import { corruptProfraws, parseReportArgs, reportCommand } from "./llvm-cov-report.mjs";

describe("parseReportArgs (#7563)", () => {
  it("takes <output> [max-attempts] and passes everything after -- through", () => {
    expect(parseReportArgs(["out.lcov", "3", "--", "--ignore-filename-regex", "x"])).toEqual({
      output: "out.lcov",
      attempts: "3",
      extra: ["--ignore-filename-regex", "x"],
    });
    expect(parseReportArgs(["out.lcov"])).toEqual({
      output: "out.lcov",
      attempts: undefined,
      extra: [],
    });
  });

  it("ignores positionals past the second and treats only the first -- as the split", () => {
    expect(parseReportArgs(["o", "2", "x", "--", "a", "--", "b"])).toEqual({
      output: "o",
      attempts: "2",
      extra: ["a", "--", "b"],
    });
  });

  it("leaves output undefined when nothing is given, so main prints the usage", () => {
    expect(parseReportArgs([]).output).toBeUndefined();
    expect(parseReportArgs(["--", "x"]).output).toBeUndefined();
  });
});

describe("reportCommand / corruptProfraws", () => {
  it("builds the cargo llvm-cov report argv", () => {
    expect(reportCommand("o.lcov", ["--x"])).toEqual([
      "llvm-cov",
      "report",
      "--x",
      "--lcov",
      "--output-path",
      "o.lcov",
    ]);
  });

  it("lists the corrupt profiles llvm-profdata warned about", () => {
    const stderr = "warning: /t/a.profraw: invalid instrumentation profile\nwarning: other\n";
    expect(corruptProfraws(stderr)).toEqual(["/t/a.profraw"]);
  });
});
