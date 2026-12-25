import { Lexer, type Token, type Tokens } from "marked";

import { isAllowedExternalUrl } from "@/utils/safeOpenExternal";

/**
 * Release notes as plain data (#8575).
 *
 * The update feed hands over the GitHub release body as markdown. Shown as
 * plain text it reads as `## What's Changed`, bare URLs that can't be clicked
 * and `by @someone in https://…/pull/8100`. `marked`'s lexer (already in the
 * app through Monaco) reads the markdown; this folds its tokens into the few
 * shapes `ReleaseNotes` renders as React elements. Nothing is ever handed to
 * `innerHTML`: raw HTML in the notes is dropped, and a link is only a link
 * when its scheme passes {@link isAllowedExternalUrl}.
 */

/** One run of text inside a block. */
export type NotesInline =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "emphasis"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; href: string };

/** One block of the notes. */
export type NotesBlock =
  | { kind: "heading"; level: number; inline: NotesInline[] }
  | { kind: "list"; ordered: boolean; items: NotesInline[][] }
  | { kind: "paragraph"; inline: NotesInline[] };

/**
 * GitHub's generated "What's Changed" lines end in `by @handle in <PR URL>`.
 * The handle means nothing in the app; the PR link stays (shown as `#8100`).
 */
const CREDIT = /[ \t]+by[ \t]+@[\w-]+(?:\[bot\])?[ \t]+in[ \t]+(?=https?:\/\/)/g;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** The lexer keeps text HTML-escaped; React escapes it again, so undo it. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1] === "x" || name[1] === "X"
          ? parseInt(name.slice(2), 16)
          : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/**
 * The words a URL is shown as: GitHub pull requests and issues as `#8100`, a
 * compare link as its range, a release tag as the tag, anything else as host
 * and path.
 */
export function shortUrlLabel(href: string): string {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return href;
  }
  if (url.hostname === "github.com") {
    const ref = url.pathname.match(/^\/[^/]+\/[^/]+\/(?:pull|issues)\/(\d+)\/?$/);
    if (ref) return `#${ref[1]}`;
    const compare = url.pathname.match(/^\/[^/]+\/[^/]+\/compare\/(.+)$/);
    if (compare) return decodeURIComponent(compare[1]);
    const tag = url.pathname.match(/^\/[^/]+\/[^/]+\/releases\/tag\/(.+)$/);
    if (tag) return decodeURIComponent(tag[1]);
  }
  return `${url.hostname}${url.pathname.replace(/\/$/, "")}`;
}

/** The plain words of a token and everything inside it. */
function plainText(token: Token): string {
  if (token.type === "html") return "";
  const inner = (token as { tokens?: Token[] }).tokens;
  if (inner?.length) return inner.map(plainText).join("");
  if (token.type === "br") return " ";
  return decodeEntities((token as { text?: string }).text ?? "");
}

/** Fold inline tokens into runs, merging neighbouring text. */
function inlineRuns(tokens: Token[] | undefined): NotesInline[] {
  const out: NotesInline[] = [];
  const push = (run: NotesInline) => {
    const last = out[out.length - 1];
    if (run.kind === "text" && last?.kind === "text") last.text += run.text;
    else if (run.kind !== "text" || run.text) out.push(run);
  };
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "strong":
        push({ kind: "strong", text: plainText(token) });
        break;
      case "em":
        push({ kind: "emphasis", text: plainText(token) });
        break;
      case "codespan":
        push({ kind: "code", text: decodeEntities((token as Tokens.Codespan).text) });
        break;
      case "link": {
        const { href } = token as Tokens.Link;
        const words = plainText(token);
        const text = words === href || words === "" ? shortUrlLabel(href) : words;
        push(isAllowedExternalUrl(href) ? { kind: "link", text, href } : { kind: "text", text });
        break;
      }
      case "text": {
        const nested = (token as Tokens.Text).tokens;
        if (nested?.length) for (const run of inlineRuns(nested)) push(run);
        else push({ kind: "text", text: plainText(token) });
        break;
      }
      default:
        // html is dropped; images, line breaks and the rest read as their words.
        push({ kind: "text", text: plainText(token) });
    }
  }
  return out;
}

/** A list item's runs: its paragraphs and text, nested lists flattened in. */
function itemRuns(item: Tokens.ListItem): NotesInline[] {
  const runs: NotesInline[] = [];
  for (const token of item.tokens) {
    if (token.type === "list") {
      for (const nested of (token as Tokens.List).items) {
        runs.push({ kind: "text", text: " · " }, ...itemRuns(nested));
      }
    } else if (token.type === "text" || token.type === "paragraph") {
      if (runs.length) runs.push({ kind: "text", text: " " });
      runs.push(...inlineRuns((token as Tokens.Text).tokens ?? [token]));
    }
  }
  return runs;
}

/** Turn release-notes markdown into blocks. Empty notes give no blocks. */
export function parseReleaseNotes(markdown: string): NotesBlock[] {
  const blocks: NotesBlock[] = [];
  const walk = (tokens: Token[]) => {
    for (const token of tokens) {
      switch (token.type) {
        case "heading": {
          const heading = token as Tokens.Heading;
          blocks.push({
            kind: "heading",
            level: heading.depth,
            inline: inlineRuns(heading.tokens),
          });
          break;
        }
        case "list": {
          const list = token as Tokens.List;
          const items = list.items.map(itemRuns).filter((runs) => runs.length > 0);
          if (items.length) blocks.push({ kind: "list", ordered: list.ordered, items });
          break;
        }
        case "blockquote":
          walk((token as Tokens.Blockquote).tokens);
          break;
        case "paragraph":
        case "text":
        case "code": {
          const inline =
            token.type === "code"
              ? [{ kind: "code" as const, text: (token as Tokens.Code).text }]
              : inlineRuns((token as Tokens.Paragraph).tokens ?? [token]);
          if (inline.some((run) => run.kind !== "text" || run.text.trim())) {
            blocks.push({ kind: "paragraph", inline });
          }
          break;
        }
        default:
          // space, hr, html (comments from release templates), tables: not shown.
          break;
      }
    }
  };
  walk(Lexer.lex(markdown.replace(CREDIT, " ")));
  return blocks;
}
