import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { fileURLToPath } from "url";
import path from "path";
import {
  ENDPOINTS,
  checkAboutLink,
  checkControlLabels,
  checkEndpoints,
  checkHttpClients,
  checkLinks,
  checkRepo,
  controlLabels,
  endpointText,
  headingAnchors,
  isLiteral,
  linkTargets,
  phonesHomeParagraph,
  slugify,
} from "./check-privacy-notice.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

let tmp = null;

/** A scratch repo holding `files` ({ "rel/path": "content" }). */
function repo(files) {
  tmp = mkdtempSync(path.join(tmpdir(), "privacy-check-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    writeFileSync(path.join(tmp, rel), content);
  }
  return tmp;
}

afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = null;
});

describe("slugify / headingAnchors", () => {
  it("matches GitHub's heading anchors", () => {
    expect(slugify("Deleting it all")).toBe("deleting-it-all");
    expect(slugify("Plugin index and plugin updates")).toBe("plugin-index-and-plugin-updates");
    expect(slugify("Transfers outside the EU")).toBe("transfers-outside-the-eu");
  });
  it("ignores headings inside code fences", () => {
    expect(headingAnchors("# Real\n```\n# Fake\n```\n")).toEqual(new Set(["real"]));
  });
});

describe("linkTargets", () => {
  it("skips links inside code spans", () => {
    expect(linkTargets("[a](a.md) `[b](b.md)`")).toEqual(["a.md"]);
  });
});

describe("checkLinks", () => {
  it("accepts existing files and headings", () => {
    const root = repo({
      "docs/privacy.md": "# Privacy\n\n## In short\n\n[top](#in-short) [web](https://example.com)",
      "docs/installation.md": "# Install\n\n## Requirements\n",
    });
    expect(checkLinks(root, "docs/privacy.md")).toEqual([]);
  });
  it("resolves links relative to the notice's folder", () => {
    const root = repo({
      "docs/privacy.md": "[guide](installation.md#requirements) [lic](../LICENSE)",
      "docs/installation.md": "# Install\n\n## Requirements\n",
      LICENSE: "MIT\n",
    });
    expect(checkLinks(root, "docs/privacy.md")).toEqual([]);
  });
  it("reports a missing file and a missing heading", () => {
    const root = repo({
      "docs/privacy.md":
        "# Privacy\n\n[gone](gone.md) [bad](installation.md#nope) [self](#also-nope)",
      "docs/installation.md": "# Install\n",
    });
    const problems = checkLinks(root, "docs/privacy.md");
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/gone\.md" points at a missing file/);
    expect(problems[1]).toMatch(/#nope" names a heading that does not exist/);
    expect(problems[2]).toMatch(/#also-nope" names a heading/);
  });
});

describe("checkAboutLink", () => {
  const about = (url) => ({
    "app/src/components/Settings/AboutSettings.tsx": `const PRIVACY_URL = "${url}";`,
  });
  it("accepts a URL naming an existing repo file", () => {
    const root = repo({
      ...about("https://github.com/armaxri/termiHub/blob/main/docs/privacy.md"),
      "docs/privacy.md": "# Privacy\n",
    });
    expect(checkAboutLink(root)).toEqual([]);
  });
  it("rejects a URL naming a missing file", () => {
    const root = repo(about("https://github.com/armaxri/termiHub/blob/main/docs/nope.md"));
    expect(checkAboutLink(root)[0]).toMatch(/docs\/nope\.md, which does not exist/);
  });
});

describe("endpoints", () => {
  it("fills the repository placeholder and cuts at the next one", () => {
    expect(endpointText("https://github.com/{GITHUB_REPO}/releases/download/{tag}/")).toBe(
      "github.com/armaxri/termiHub/releases/download/"
    );
  });
  it("reports an endpoint the notice does not name", () => {
    const endpoints = [{ what: "x", file: "x.rs", pattern: /URL: &str = "([^"]+)"/ }];
    const root = repo({ "x.rs": 'const URL: &str = "https://new.example/feed";' });
    expect(checkEndpoints(root, "nothing here", endpoints)[0]).toMatch(
      /does not name "new\.example\/feed"/
    );
    expect(checkEndpoints(root, "see new.example/feed", endpoints)).toEqual([]);
  });
  it("reports an endpoint whose source constant is gone", () => {
    const endpoints = [{ what: "x", file: "x.rs", pattern: /URL: &str = "([^"]+)"/ }];
    const root = repo({ "x.rs": "// moved" });
    expect(checkEndpoints(root, "", endpoints)[0]).toMatch(/endpoint not found in x\.rs/);
  });
  it("finds every real endpoint in the repository", () => {
    expect(checkEndpoints(ROOT, "", ENDPOINTS).filter((p) => /not found/.test(p))).toEqual([]);
  });
});

describe("checkHttpClients", () => {
  it("flags a new reqwest user and ignores test files", () => {
    const root = repo({
      "app/src-tauri/src/new_feed.rs": "use reqwest::Client;",
      "app/src-tauri/src/new_feed_tests.rs": "use reqwest::Client;",
      "app/src-tauri/src/commands/update.rs": "use reqwest::Client;",
    });
    const problems = checkHttpClients(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^app\/src-tauri\/src\/new_feed\.rs uses reqwest/);
  });
});

describe("controlLabels", () => {
  it("splits Settings paths into steps and skips lead-ins, code and NOT_CONTROLS", () => {
    const text =
      "- **Where:** x. Turn off **Settings → Updates → Check for updates automatically**, " +
      "click **Check now**. **Diagnostics bundle.** `**Not code**` **only on your computer**";
    expect(controlLabels(text)).toEqual([
      "Settings",
      "Updates",
      "Check for updates automatically",
      "Check now",
    ]);
  });
  it("joins a label wrapped across lines", () => {
    expect(controlLabels("**Check for plugin updates\n  automatically**")).toEqual([
      "Check for plugin updates automatically",
    ]);
  });
});

describe("isLiteral", () => {
  const source = `const a = "Browse…";\n<h2>Add a plugin</h2>\n<Button>\n  Check now\n</Button>`;
  it("finds quoted strings and JSX text", () => {
    expect(isLiteral(source, "Browse…")).toBe(true);
    expect(isLiteral(source, "Add a plugin")).toBe(true);
    expect(isLiteral(source, "Check now")).toBe(true);
  });
  it("rejects labels that only appear inside longer text", () => {
    expect(isLiteral(source, "Browse")).toBe(false);
    expect(isLiteral(source, "a plugin")).toBe(false);
  });
});

describe("phonesHomeParagraph", () => {
  it("returns the blockquote line", () => {
    expect(phonesHomeParagraph("# x\n\n> **What phones home:** y\n\nz")).toBe(
      "> **What phones home:** y"
    );
    expect(phonesHomeParagraph("# x")).toBe("");
  });
});

describe("checkControlLabels", () => {
  const src = {
    "app/src/Settings.tsx": `<h2>Add a plugin</h2><Button>{loaded ? "Refresh" : "Browse…"}</Button>
const c = ["Settings", "Plugins", "Updates", "Check for updates automatically"];`,
    "app/src/Settings.test.tsx": `const stale = "Load plugin index";`,
  };
  it("accepts labels that exist in app/src/", () => {
    const root = repo({
      ...src,
      "docs/privacy.md": "Click **Settings → Plugins → Add a plugin → Browse…** or **Refresh**.",
      "docs/installation.md":
        "> **What phones home:** turn off **Settings → Updates → Check for updates automatically**.",
    });
    expect(checkControlLabels(root)).toEqual([]);
  });
  it("flags a stale label in the notice and the install guide paragraph (#7213)", () => {
    const root = repo({
      ...src,
      "docs/privacy.md": "Click **Load plugin index**.",
      "docs/installation.md":
        "**Old label** outside the paragraph is ignored.\n\n" +
        "> **What phones home:** **Settings → Updates → Auto-check for updates**.",
    });
    const problems = checkControlLabels(root);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/docs\/privacy\.md: "Load plugin index"/);
    expect(problems[1]).toMatch(/docs\/installation\.md .*"Auto-check for updates"/);
  });
  it("flags an install guide without the paragraph", () => {
    const root = repo({ ...src, "docs/privacy.md": "", "docs/installation.md": "# termiHub" });
    expect(checkControlLabels(root)).toEqual([
      'docs/installation.md: no "What phones home" paragraph',
    ]);
  });
});

describe("the repository", () => {
  it("passes every privacy notice check", () => {
    expect(checkRepo(ROOT)).toEqual([]);
  });
});
