import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import ts from "typescript";

/**
 * Guard (#8077): every way from one Settings page to another is a
 * {@link SettingsPageLink}. A page that calls `openSettingsTab` from its own
 * button draws its own look (ghost, secondary, a coloured ghost), and the user
 * meets three looks for one thing.
 */

const SETTINGS_DIR = dirname(fileURLToPath(import.meta.url));
const SHARED = "SettingsPageLink.tsx";

function sources(): [string, ts.SourceFile][] {
  return readdirSync(SETTINGS_DIR)
    .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
    .map((name) => [
      name,
      ts.createSourceFile(
        name,
        readFileSync(join(SETTINGS_DIR, name), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
      ),
    ]);
}

function walk(sf: ts.SourceFile, fn: (node: ts.Node) => void): void {
  const visit = (n: ts.Node) => {
    fn(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

function where(file: string, sf: ts.SourceFile, node: ts.Node): string {
  return `${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
}

function tagName(node: ts.JsxElement | ts.JsxSelfClosingElement): string {
  return (ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName).getText();
}

function className(node: ts.JsxElement | ts.JsxSelfClosingElement): string {
  const attrs = ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes;
  for (const prop of attrs.properties) {
    if (ts.isJsxAttribute(prop) && prop.name.getText() === "className") {
      const init = prop.initializer;
      if (init && ts.isStringLiteral(init)) return init.text;
      return init?.getText() ?? "";
    }
  }
  return "";
}

/** Every JSX element below `node`. */
function descendants(node: ts.Node): (ts.JsxElement | ts.JsxSelfClosingElement)[] {
  const out: (ts.JsxElement | ts.JsxSelfClosingElement)[] = [];
  ts.forEachChild(node, function visit(n) {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n);
    ts.forEachChild(n, visit);
  });
  return out;
}

describe("Settings pages link to each other through SettingsPageLink (#8077)", () => {
  const files = sources();

  it("only SettingsPageLink opens another Settings page", () => {
    const offenders: string[] = [];
    for (const [file, sf] of files) {
      if (file === SHARED) continue;
      walk(sf, (n) => {
        if (ts.isCallExpression(n) && /(^|\.)openSettingsTab$/.test(n.expression.getText())) {
          offenders.push(where(file, sf, n));
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("every link line holds a SettingsPageLink and no other button", () => {
    const offenders: string[] = [];
    let lines = 0;
    for (const [file, sf] of files) {
      walk(sf, (n) => {
        if (!ts.isJsxElement(n) || !className(n).includes("settings-panel__link-line")) return;
        lines++;
        const inner = descendants(n).map(tagName);
        if (!inner.includes("SettingsPageLink")) {
          offenders.push(`${where(file, sf, n)} has no SettingsPageLink`);
        }
        if (inner.includes("Button")) {
          offenders.push(`${where(file, sf, n)} builds its own Button`);
        }
      });
    }
    // Terminal, Connection defaults and Backup & restore (sanity check on the scan).
    expect(lines).toBeGreaterThanOrEqual(3);
    expect(offenders).toEqual([]);
  });

  it("keeps the old per-page link looks out of the stylesheet", () => {
    const css = readFileSync(join(SETTINGS_DIR, "SettingsPanel.css"), "utf8");
    expect(css).not.toContain("accessibility-link-row__action");
  });
});
