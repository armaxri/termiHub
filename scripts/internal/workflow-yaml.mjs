// Structural reading of GitHub Actions workflow and composite-action YAML for
// the CI gates in scripts/internal/ (#7561).
//
// The gates used to rebuild the YAML structure by counting indentation, which
// read zero jobs from a 4-space-indented workflow and misread quoted keys and
// flow mappings. These helpers parse with the `yaml` package instead and keep
// the `file:line` locations the gates report via its LineCounter.

import { LineCounter, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

/**
 * Parse workflow YAML. Throws on a syntax error so a gate never passes
 * vacuously over a file it could not read.
 *
 * @param {string} text
 * @returns {{ doc: import("yaml").Document.Parsed, lineCounter: LineCounter }}
 */
export function parseWorkflowDocument(text) {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter });
  if (doc.errors.length > 0) throw new Error(`invalid workflow YAML: ${doc.errors[0].message}`);
  return { doc, lineCounter };
}

/**
 * The workflow as plain JS (an empty object for an empty or non-mapping file).
 *
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export function parseWorkflow(text) {
  const value = parseWorkflowDocument(text).doc.toJS();
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** A scalar setting as the gates compare it: a string, "" for null. */
export function scalarText(value) {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * Every step that `uses:` an action: each mapping item of any `steps:`
 * sequence (job steps, composite `runs.steps`).
 *
 * @param {string} text
 * @returns {{ uses: string, line: number, keys: Record<string, unknown>,
 *   with: Record<string, unknown> }[]} `line` is the 1-based line of `uses:`.
 */
export function stepsUsingActions(text) {
  const { doc, lineCounter } = parseWorkflowDocument(text);
  const steps = [];
  visit(doc, {
    Pair(_, pair) {
      if (!isScalar(pair.key) || pair.key.value !== "steps" || !isSeq(pair.value)) return;
      for (const item of pair.value.items) {
        if (!isMap(item)) continue;
        const usesPair = item.items.find((p) => isScalar(p.key) && p.key.value === "uses");
        if (!usesPair || !isScalar(usesPair.value)) continue;
        const step = item.toJS(doc);
        const withValue = step.with;
        steps.push({
          uses: String(usesPair.value.value),
          line: lineCounter.linePos(usesPair.key.range[0]).line,
          keys: step,
          with:
            withValue !== null && typeof withValue === "object" && !Array.isArray(withValue)
              ? withValue
              : {},
        });
      }
    },
  });
  return steps;
}

/** A `needs:` value as a list of job ids (a scalar or a sequence). */
function needsList(value) {
  if (Array.isArray(value)) return value.map(scalarText);
  if (typeof value === "string" && value !== "") return [value];
  return [];
}

/**
 * Each job of a workflow with its `name`, `needs`, `if`, `continue-on-error`
 * and `timeout-minutes` (a number, or the raw string when it is an
 * expression). Any indentation, quoted ids, flow or block `needs` and
 * folded/literal `if` values read the same; a multi-line `if` is joined with
 * single spaces. pr-gate.test.mjs uses it to keep the PR Gate's `needs:` in
 * sync with code-quality.yml.
 *
 * @param {string} text
 * @returns {Map<string, {name?: string, needs: string[], if?: string, continueOnError: boolean,
 *   timeoutMinutes?: number | string}>}
 */
export function parseWorkflowJobs(text) {
  const jobs = new Map();
  const declared = parseWorkflow(text).jobs;
  if (declared === null || typeof declared !== "object") return jobs;
  for (const [id, def] of Object.entries(declared)) {
    const spec = def !== null && typeof def === "object" ? def : {};
    const job = {
      needs: needsList(spec.needs),
      continueOnError: spec["continue-on-error"] === true,
    };
    if (spec.name !== undefined) job.name = scalarText(spec.name);
    if (spec.if !== undefined)
      job.if = scalarText(spec.if)
        .replace(/\s*\n\s*/g, " ")
        .trim();
    if (spec["timeout-minutes"] !== undefined) {
      const raw = scalarText(spec["timeout-minutes"]);
      job.timeoutMinutes = /^\d+$/.test(raw) ? Number(raw) : raw;
    }
    jobs.set(id, job);
  }
  return jobs;
}
