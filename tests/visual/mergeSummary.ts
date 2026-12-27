/**
 * Reporter for merging the Rendered Visual Checks shards (#8250). CI runs the
 * suite as eight Playwright shards (#9702); the `Rendered Visual Checks` job
 * merges their blob reports with merge.config.ts, which prints the usual list
 * output (every failure with its spec and error) and adds this reporter. It writes one
 * summary for the whole suite: the test counts, the tests that never ran
 * (cut off by the globalTimeout) and every failed test with its spec. The
 * summary goes to the job summary on CI, to stdout locally. Then it runs the
 * stale-allowlist check over the merged usage records, which no single shard
 * holds completely.
 */

import { appendFileSync } from "node:fs";
import { relative } from "node:path";

import type { FullResult, Reporter, Suite, TestCase } from "@playwright/test/reporter";

import { reportStaleAllowlist } from "./staleAllowlist";

/** The longest failure list the summary prints in full. */
const MAX_LISTED = 100;

/**
 * A test Playwright never ran: no result (cut off by the globalTimeout) or only
 * interrupted ones. A test skipped on purpose carries a `skip` annotation.
 */
function neverRan(test: TestCase): boolean {
  const annotations = [...test.annotations, ...test.results.flatMap((r) => r.annotations ?? [])];
  if (annotations.some((a) => a.type === "skip" || a.type === "fixme")) return false;
  return test.results.every((r) => r.status === "skipped" || r.status === "interrupted");
}

/** `spec.ts:12 › describe › title`, the same shape as the list reporter. */
function label(test: TestCase): string {
  const file = relative(process.cwd(), test.location.file);
  return [`${file}:${test.location.line}`, ...test.titlePath().slice(3)].join(" › ");
}

export function summarize(tests: TestCase[], status: FullResult["status"]): string {
  const outcome = (o: ReturnType<TestCase["outcome"]>) => tests.filter((t) => t.outcome() === o);
  const failed = outcome("unexpected");
  const flaky = outcome("flaky");
  const notRun = tests.filter((t) => t.outcome() === "skipped" && neverRan(t));
  const skipped = outcome("skipped").length - notRun.length;
  const lines = [
    "## Rendered Visual Checks",
    "",
    `Merged run: **${status}**, ${tests.length} tests.`,
    "",
    "| Passed | Failed | Flaky | Skipped | Did not run |",
    "| --- | --- | --- | --- | --- |",
    `| ${outcome("expected").length} | ${failed.length} | ${flaky.length} | ${skipped} | ${notRun.length} |`,
  ];
  const list = (title: string, items: TestCase[]) => {
    if (items.length === 0) return;
    lines.push("", `### ${title}`, "");
    for (const test of items.slice(0, MAX_LISTED)) lines.push(`- \`${label(test)}\``);
    if (items.length > MAX_LISTED) lines.push(`- ... and ${items.length - MAX_LISTED} more`);
  };
  list("Failed", failed);
  list("Flaky", flaky);
  list("Did not run", notRun);
  return `${lines.join("\n")}\n`;
}

export default class MergeSummary implements Reporter {
  private root: Suite | undefined;

  onBegin(_config: unknown, suite: Suite): void {
    this.root = suite;
  }

  onEnd(result: FullResult): void {
    const summary = summarize(this.root?.allTests() ?? [], result.status);
    const file = process.env.GITHUB_STEP_SUMMARY;
    if (file) appendFileSync(file, summary);
    else console.log(summary);
    reportStaleAllowlist();
  }

  printsToStdio(): boolean {
    return !process.env.GITHUB_STEP_SUMMARY;
  }
}
