import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * No stylesheet may select on the `style` attribute (`[style]`, `[style*=…]`,
 * …) (#6984). Once any rule matches on it, WebKit (WKWebView on macOS,
 * WebKitGTK on Linux) re-serializes an element's inline style on every inline
 * style write. The test bridge's screenshot verb copies the DOM with
 * html-to-image, which writes hundreds of properties per element, so a single
 * `:root[style*="--var"]` rule turned a ~0.9s capture into ~14s on Linux and
 * timed out grades. Toggle a class instead.
 */

const SRC = join(__dirname, "..");

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

/** `[style…]` attribute selectors in `css`, comments removed. */
function styleAttributeSelectors(css: string): string[] {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return code.match(/\[\s*style\s*(?:[~|^$*]?=[^\]]*)?\]/gi) ?? [];
}

describe("no style-attribute selectors (#6984)", () => {
  it("finds a style-attribute selector and ignores comments and look-alikes", () => {
    expect(styleAttributeSelectors(':root.a[style*="--w"] b { x: y }')).toEqual(['[style*="--w"]']);
    expect(styleAttributeSelectors("[style] { x: y }")).toEqual(["[style]"]);
    expect(styleAttributeSelectors("/* [style*=x] */ [data-style] { x: y }")).toEqual([]);
  });

  it("no stylesheet under src selects on the style attribute", () => {
    const files = cssFiles(SRC);
    expect(files.length).toBeGreaterThan(20);
    const offenders = files.flatMap((file) =>
      styleAttributeSelectors(readFileSync(file, "utf8")).map(
        (sel) => `${relative(SRC, file)}: ${sel}`
      )
    );
    expect(offenders).toEqual([]);
  });
});
