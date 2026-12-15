// Renders the release evidence pack (#7638) as Markdown or one self-contained
// HTML page. release-evidence.mjs collects the evidence; this only formats it.
// Tested by release-evidence.test.mjs.

const short = (sha) => String(sha ?? "").slice(0, 9);

export const LABEL = {
  pass: "PASS",
  fail: "FAIL",
  pending: "RUNNING",
  missing: "MISSING",
  waiting: "WAITING",
};

const mdCell = (s) =>
  String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ");
/** "3 pass, 1 fail": the gate count per state, worst first. */
const summary = (ev) =>
  Object.keys(ev.counts)
    .filter((s) => ev.counts[s])
    .map((s) => `${ev.counts[s]} ${LABEL[s].toLowerCase()}`)
    .join(", ");

const day = (iso) => (iso ? String(iso).slice(0, 10) : "");

/**
 * Render the evidence as one Markdown page.
 *
 * @param {ReturnType<typeof import("./release-evidence.mjs").collectEvidence>} ev
 */
export function renderMarkdown(ev) {
  const lines = [
    `# Release evidence for ${short(ev.sha)}`,
    "",
    `- Commit: \`${ev.sha}\` (${day(ev.date)}) ${mdCell(ev.subject)}`,
    `- Generated: ${ev.generated}`,
    `- Gates: ${summary(ev)}`,
    "",
    "| Gate | Result | Evidence | Detail | Run | Date |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const gate of ev.gates) {
    gate.items.forEach((item, i) => {
      const head = i === 0 ? `**${gate.id}** ${mdCell(gate.title)}` : "";
      const links = item.links
        .map((l) => (l.url ? `[${mdCell(l.text)}](${l.url})` : mdCell(l.text)))
        .join(", ");
      lines.push(
        `| ${head} | ${LABEL[item.state]} | ${mdCell(item.label)} | ${mdCell(item.detail)} | ` +
          `${links} | ${day(item.date)} |`
      );
    });
  }
  lines.push("", "## Product-run UI grades", "");
  if (ev.grades.length === 0) {
    lines.push("No merged UI review given.");
  } else {
    lines.push("| Surface | Grade | Previous | Reviewer's reason |", "| --- | --- | --- | --- |");
    for (const g of ev.grades) {
      lines.push(
        `| ${mdCell(g.surface)} | ${g.grade ?? "-"} | ${g.previous ?? "-"} | ${mdCell(g.reason)} |`
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const safeUrl = (url) => (/^https:\/\//.test(String(url ?? "")) ? esc(url) : "");

/**
 * Render the evidence as one self-contained HTML page (all text escaped, only
 * https links).
 *
 * @param {ReturnType<typeof import("./release-evidence.mjs").collectEvidence>} ev
 */
export function renderHtml(ev) {
  const rows = ev.gates
    .flatMap((gate) =>
      gate.items.map((item, i) => {
        const head =
          i === 0
            ? `<th rowspan="${gate.items.length}" scope="rowgroup">${esc(gate.id)}<br>` +
              `<span class="t">${esc(gate.title)}</span></th>`
            : "";
        const links = item.links
          .map((l) =>
            safeUrl(l.url) ? `<a href="${safeUrl(l.url)}">${esc(l.text)}</a>` : esc(l.text)
          )
          .join(", ");
        return (
          `<tr>${head}<td class="s ${item.state}">${LABEL[item.state]}</td>` +
          `<td>${esc(item.label)}</td><td>${esc(item.detail)}</td><td>${links}</td>` +
          `<td>${esc(day(item.date))}</td></tr>`
        );
      })
    )
    .join("\n");
  const grades =
    ev.grades.length === 0
      ? "<p>No merged UI review given.</p>"
      : "<table><thead><tr><th>Surface</th><th>Grade</th><th>Previous</th>" +
        "<th>Reviewer's reason</th></tr></thead><tbody>" +
        ev.grades
          .map(
            (g) =>
              `<tr><td>${esc(g.surface)}</td><td class="s ${
                g.grade !== null && g.grade >= ev.minGrade ? "pass" : "fail"
              }">${g.grade ?? "-"}</td><td>${g.previous ?? "-"}</td><td>${esc(g.reason)}</td></tr>`
          )
          .join("") +
        "</tbody></table>";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Release evidence ${esc(short(ev.sha))}</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:2rem;color:#1d1d1f;background:#fff}
table{border-collapse:collapse;margin:1rem 0;width:100%}
th,td{border:1px solid #d0d0d5;padding:.35rem .5rem;text-align:left;vertical-align:top}
th .t{font-weight:400}
.s{font-weight:600;white-space:nowrap}
.pass{color:#1a7f37}.fail{color:#cf222e}.pending,.missing{color:#9a6700}.waiting{color:#57606a}
code{font-size:13px}
</style>
</head>
<body>
<h1>Release evidence for ${esc(short(ev.sha))}</h1>
<p>Commit <code>${esc(ev.sha)}</code> (${esc(day(ev.date))}) ${esc(ev.subject)}<br>
Generated ${esc(ev.generated)}. Gates: ${esc(summary(ev))}.</p>
<table>
<thead><tr><th>Gate</th><th>Result</th><th>Evidence</th><th>Detail</th><th>Run</th><th>Date</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<h2>Product-run UI grades</h2>
${grades}
</body>
</html>
`;
}
