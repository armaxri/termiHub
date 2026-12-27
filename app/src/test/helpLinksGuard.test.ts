// @vitest-environment node
/**
 * Every docs link is built in one place and names a file that exists (#9475).
 * `services/helpLinks.ts` builds each link to a repository file with `docUrl`,
 * which points a release at its own tag and a development build at `develop`.
 * A hand-written `github.com/armaxri/termiHub/blob/...` URL elsewhere, a linked
 * path the working tree does not have, or an anchor its doc has no heading for
 * fails here, so a doc rename breaks the build, not the installed app's link.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LINKED_DOCS } from "@/services/helpLinks";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The one file that builds repository file links. */
const OWNER = "services/helpLinks.ts";

/** Every non-test source under `dir` (relative to `src/`). */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(`${SRC}${rel}`).isDirectory()) {
      if (name === "node_modules" || name === "test" || name === "__mocks__") continue;
      out.push(...sources(rel));
    } else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push(rel);
    }
  }
  return out;
}

/** GitHub's anchor for a Markdown heading. */
function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

describe("docs links (#9475)", () => {
  it("builds every repository file link in services/helpLinks.ts", () => {
    const offenders = sources("")
      .filter((rel) => rel !== OWNER)
      .filter((rel) =>
        /github\.com\/armaxri\/termiHub\/blob\//i.test(readFileSync(`${SRC}${rel}`, "utf8"))
      );
    expect(offenders).toEqual([]);
  });

  it("links only files that exist in the repository", () => {
    expect(LINKED_DOCS.length).toBeGreaterThan(0);
    const missing = LINKED_DOCS.filter((doc) => !existsSync(`${REPO_ROOT}${doc.path}`)).map(
      (doc) => doc.path
    );
    expect(missing).toEqual([]);
  });

  it("links only anchors their doc has a heading for", () => {
    const broken = LINKED_DOCS.filter((doc) => doc.anchor)
      .filter((doc) => {
        const text = readFileSync(`${REPO_ROOT}${doc.path}`, "utf8");
        const anchors = [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => slug(m[1]));
        return !anchors.includes(doc.anchor!);
      })
      .map((doc) => `${doc.path}#${doc.anchor}`);
    expect(broken).toEqual([]);
  });
});
