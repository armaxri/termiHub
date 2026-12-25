import { describe, expect, it } from "vitest";
import { parseReleaseNotes, shortUrlLabel, type NotesBlock } from "./releaseNotesMarkdown";

/** A GitHub-generated release body, as the update feed carries it. */
const GITHUB_BODY = [
  "<!-- Release notes generated using configuration in .github/release.yml -->",
  "",
  "## What's Changed",
  "### Features",
  "* feat(ssh): faster reconnects by @someone in https://github.com/armaxri/termiHub/pull/8100",
  "* fix: keep `~/.ssh` & <b>tabs</b> by @dependabot[bot] in https://github.com/armaxri/termiHub/pull/8101",
  "",
  "**Full Changelog**: https://github.com/armaxri/termiHub/compare/v0.1.0...v0.2.0",
].join("\n");

/** Every visible word of the blocks, as a reader would see them. */
function visibleText(blocks: NotesBlock[]): string {
  const runs = blocks.flatMap((b) => (b.kind === "list" ? b.items.flat() : b.inline));
  return runs.map((r) => r.text).join("|");
}

describe("parseReleaseNotes (#8575)", () => {
  it("turns a GitHub release body into headings, a list and links", () => {
    const blocks = parseReleaseNotes(GITHUB_BODY);
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "heading", "list", "paragraph"]);
    expect(blocks[0]).toEqual({
      kind: "heading",
      level: 2,
      inline: [{ kind: "text", text: "What's Changed" }],
    });
    const list = blocks[2] as Extract<NotesBlock, { kind: "list" }>;
    expect(list.items[0]).toEqual([
      { kind: "text", text: "feat(ssh): faster reconnects " },
      { kind: "link", text: "#8100", href: "https://github.com/armaxri/termiHub/pull/8100" },
    ]);
  });

  it("shows no markdown markers, @handles, comments or raw HTML", () => {
    const text = visibleText(parseReleaseNotes(GITHUB_BODY));
    expect(text).not.toMatch(/##|\*\*|@someone|@dependabot|<!--|<b>|https:\/\//);
    // Escaped characters read as themselves; inline code keeps its words.
    expect(text).toContain("~/.ssh");
    expect(text).toContain(" & ");
    expect(text).toContain("v0.1.0...v0.2.0");
  });

  it("keeps a link only when its scheme is allowed", () => {
    const [block] = parseReleaseNotes(
      "[run](javascript:alert(1)) and [docs](https://example.com/d)"
    );
    expect(block.kind).toBe("paragraph");
    const inline = (block as Extract<NotesBlock, { kind: "paragraph" }>).inline;
    expect(inline.filter((r) => r.kind === "link")).toEqual([
      { kind: "link", text: "docs", href: "https://example.com/d" },
    ]);
    expect(inline.map((r) => r.text).join("")).toBe("run and docs");
  });

  it("reads plain text and numbered lists", () => {
    const blocks = parseReleaseNotes("- Faster reconnects\n\n1. one\n2. two");
    expect(blocks).toEqual([
      { kind: "list", ordered: false, items: [[{ kind: "text", text: "Faster reconnects" }]] },
      {
        kind: "list",
        ordered: true,
        items: [[{ kind: "text", text: "one" }], [{ kind: "text", text: "two" }]],
      },
    ]);
  });

  it("gives no blocks for empty or comment-only notes", () => {
    expect(parseReleaseNotes("")).toEqual([]);
    expect(parseReleaseNotes("<!-- nothing -->\n\n")).toEqual([]);
  });
});

describe("shortUrlLabel (#8575)", () => {
  it.each([
    ["https://github.com/o/r/pull/8100", "#8100"],
    ["https://github.com/o/r/issues/12", "#12"],
    ["https://github.com/o/r/compare/v0.1.0...v0.2.0", "v0.1.0...v0.2.0"],
    ["https://github.com/o/r/releases/tag/v0.2.0", "v0.2.0"],
    ["https://example.com/docs/", "example.com/docs"],
  ])("%s reads as %s", (href, label) => {
    expect(shortUrlLabel(href)).toBe(label);
  });
});
