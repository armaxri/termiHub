// @vitest-environment node
/**
 * One disclosure (#8120). Every "Details" / "Show more" control is the shared
 * `ui/Disclosure`: a native `<details>` whose summary leads with the app's
 * chevron. Four places once showed the browser's own ▶/▼ triangle instead
 * (the agent update strip, New schedule, toast details, Settings ▸ Local
 * programs). This guard scans the app's production sources so no component
 * renders a bare `<details>`/`<summary>` or hides or styles the native marker
 * itself again.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
/** The one file allowed to render `<details>` and `<summary>`. */
const PRIMITIVE = path.join("components", "ui", "Disclosure.tsx");
/** The one stylesheet allowed to touch the native marker. */
const PRIMITIVE_STYLES = path.join("components", "ui", "ui.css");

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

/** A `<details>`/`<summary>` element, in JSX or through `createElement`. */
const NATIVE_DISCLOSURE = /<(details|summary)[\s>]|createElement\(\s*["'](details|summary)["']/;
/** A rule on the native marker, or a list-style on a summary. */
const MARKER_RULE = /::-webkit-details-marker|summary::marker|summary[^{]*\{[^}]*list-style/;

describe("one disclosure (#8120)", () => {
  it("finds the app's sources and the primitive", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(STYLES.length).toBeGreaterThan(20);
    expect(read(PRIMITIVE)).toMatch(/<details/);
    expect(read(PRIMITIVE_STYLES)).toMatch(/\.ui-disclosure__summary::-webkit-details-marker/);
  });

  it("renders <details> and <summary> only in the shared Disclosure", () => {
    const offenders = SOURCES.filter(
      ({ file, text }) => file !== PRIMITIVE && NATIVE_DISCLOSURE.test(text)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("styles the native disclosure marker only in ui.css", () => {
    const offenders = STYLES.filter(
      ({ file, text }) => file !== PRIMITIVE_STYLES && MARKER_RULE.test(text)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
