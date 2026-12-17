// @vitest-environment node
/**
 * One bar (#8079). The monitoring usage bars, the per-core CPU bars, the X
 * server setup bar and the transfer bars are all the shared `ui/Progress`. There
 * were four implementations, each with its own track, and the monitoring track
 * could not be seen. This guard scans the app's production sources so no
 * component draws its own bar again.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
/** The one file allowed to own the bar roles. */
const BAR_PRIMITIVE = path.join("components", "ui", "Progress.tsx");
/** The one stylesheet allowed to style the bar. */
const BAR_STYLES = path.join("components", "ui", "ui.css");

/** Production files under app/src with one of `extensions`, relative to it. */
function productionFiles(extensions: RegExp, dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionFiles(extensions, full));
    } else if (extensions.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
const SOURCES = productionFiles(/\.tsx?$/).map((file) => ({ file, text: read(file) }));
const STYLES = productionFiles(/\.css$/).map((file) => ({ file, text: read(file) }));

/** A hand-made bar's ARIA role. */
const BAR_ROLE = /role[=:]\s*\{?\s*["'](progressbar|meter)["']/;
/** A selector naming a bar's own track or fill. */
const OWN_BAR_SELECTOR = /\.[\w-]*(progress|meter|usage|core|bar)[\w-]*(__|-)(fill|track)\b/;

describe("one bar (#8079)", () => {
  it("finds the app's sources and stylesheets", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(STYLES.length).toBeGreaterThan(20);
    expect(read(BAR_PRIMITIVE)).toMatch(/"progressbar"/);
    expect(read(BAR_PRIMITIVE)).toMatch(/"meter"/);
  });

  it("gives the progressbar and meter roles only to the shared Progress", () => {
    const offenders = SOURCES.filter(
      ({ file, text }) => file !== BAR_PRIMITIVE && BAR_ROLE.test(text)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("styles no bar track or fill outside ui.css", () => {
    const offenders = STYLES.filter(({ file }) => file !== BAR_STYLES).flatMap(({ file, text }) =>
      [...text.matchAll(new RegExp(OWN_BAR_SELECTOR, "g"))].map((m) => `${file}: ${m[0]}`)
    );
    expect(offenders).toEqual([]);
  });

  it("restyles the shared bar's fill nowhere else (a tone is a prop)", () => {
    const offenders = STYLES.filter(
      ({ file, text }) => file !== BAR_STYLES && /\.ui-progress__fill\b/.test(text)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("flags a hand-made bar", () => {
    expect(BAR_ROLE.test('<div role="meter" aria-valuenow={4} />')).toBe(true);
    expect(OWN_BAR_SELECTOR.test(".monitoring-menu__core-track {")).toBe(true);
    expect(OWN_BAR_SELECTOR.test(".x-server-setup__progress-fill {")).toBe(true);
    expect(OWN_BAR_SELECTOR.test(".file-browser__crumb-fill {")).toBe(false);
  });
});
