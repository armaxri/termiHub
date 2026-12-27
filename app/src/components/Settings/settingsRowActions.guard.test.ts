import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import ts from "typescript";

/**
 * Guard (#8056): a settings row's action buttons sit in one place on every
 * Settings page — the `actions` slot of {@link SettingsField}, right-aligned
 * beside the label. A page that puts a button straight into a field, or wraps
 * its own button strip, places it differently from the next page.
 */

const SETTINGS_DIR = dirname(fileURLToPath(import.meta.url));

/** Button strips a page used to build by hand instead of the shared slot. */
const AD_HOC_STRIPS = [
  "settings-panel__section-actions",
  "settings-form__action-row",
  "credential-vault__actions",
];

/**
 * Files still building their own button strip. Each says why; the list only
 * shrinks.
 */
const NOT_YET_ON_THE_SLOT: Record<string, string> = {
  "WrongFileAction.tsx": "a way forward inside the Restore dialog's error, not a settings row",
};

function sources(): [string, ts.SourceFile][] {
  return readdirSync(SETTINGS_DIR)
    .filter((name) => name.endsWith(".tsx") && !name.includes(".test."))
    .map((name) => [
      name,
      ts.createSourceFile(
        name,
        readFileSync(join(SETTINGS_DIR, name), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      ),
    ]);
}

function tagName(node: ts.JsxElement | ts.JsxSelfClosingElement): string {
  const tag = ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName;
  return tag.getText();
}

/** The string value of a JSX element's `className`, or "". */
function className(node: ts.JsxElement | ts.JsxSelfClosingElement | undefined): string {
  if (!node) return "";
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

/** The JSX elements directly inside `node`'s children (through fragments and `&&`). */
function childElements(node: ts.JsxElement): (ts.JsxElement | ts.JsxSelfClosingElement)[] {
  const out: (ts.JsxElement | ts.JsxSelfClosingElement)[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      out.push(n);
      return;
    }
    if (ts.isJsxFragment(n)) {
      n.children.forEach(visit);
      return;
    }
    if (ts.isJsxExpression(n) || ts.isBinaryExpression(n) || ts.isParenthesizedExpression(n)) {
      ts.forEachChild(n, visit);
    }
  };
  node.children.forEach(visit);
  return out;
}

/** The nearest JSX element around `node` (skipping `{cond && …}` wrappers). */
function enclosingElement(node: ts.Node): ts.JsxElement | ts.JsxSelfClosingElement | undefined {
  // A JsxElement's own opening tag is its child, so start above `node` itself.
  let n: ts.Node | undefined = node.parent;
  while (n && !ts.isJsxElement(n)) n = n.parent;
  return n;
}

/** `file:line` of a node, for the failure message. */
function where(file: string, sf: ts.SourceFile, node: ts.Node): string {
  return `${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
}

function walk(sf: ts.SourceFile, fn: (node: ts.Node) => void): void {
  const visit = (n: ts.Node) => {
    fn(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

describe("settings row actions use the shared SettingsField slot (#8056)", () => {
  const files = sources();

  it("lists only files that still exist", () => {
    const names = new Set(files.map(([name]) => name));
    expect(Object.keys(NOT_YET_ON_THE_SLOT).filter((name) => !names.has(name))).toEqual([]);
  });

  it("finds the settings rows (sanity check on the scan)", () => {
    let fields = 0;
    let withActions = 0;
    for (const [, sf] of files) {
      walk(sf, (n) => {
        if (
          (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) &&
          tagName(n) === "SettingsField"
        ) {
          fields++;
          const attrs = ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes;
          if (attrs.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText() === "actions"))
            withActions++;
        }
      });
    }
    expect(fields).toBeGreaterThan(50);
    expect(withActions).toBeGreaterThan(5);
  });

  it("never puts a button or a hand-built button strip inside a SettingsField", () => {
    const offenders: string[] = [];
    for (const [file, sf] of files) {
      walk(sf, (n) => {
        if (!ts.isJsxElement(n) || tagName(n) !== "SettingsField") return;
        for (const child of childElements(n)) {
          const cls = className(child);
          if (tagName(child) === "Button" || AD_HOC_STRIPS.some((s) => cls.includes(s))) {
            offenders.push(`${where(file, sf, child)} ${tagName(child)} ${cls}`.trim());
          }
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("keeps hand-built button strips out of settings pages", () => {
    // The section header's own actions (title left, buttons right) are the one
    // other shared strip; it only ever sits in a section header.
    const offenders: string[] = [];
    for (const [file, sf] of files.filter(([name]) => !(name in NOT_YET_ON_THE_SLOT))) {
      walk(sf, (n) => {
        if (!ts.isJsxElement(n) && !ts.isJsxSelfClosingElement(n)) return;
        const cls = className(n);
        if (
          cls.includes("settings-form__action-row") ||
          cls.includes("credential-vault__actions")
        ) {
          offenders.push(`${where(file, sf, n)} ${cls}`);
        }
        if (cls.includes("settings-panel__section-actions")) {
          if (!className(enclosingElement(n)).includes("settings-panel__section-header")) {
            offenders.push(`${where(file, sf, n)} ${cls} outside a section header`);
          }
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("puts every button on Plugins, Appearance and Updates in a row's actions (#9434)", () => {
    // These pages once laid out their own strips below the text, left-aligned,
    // while every other row puts its actions right-aligned beside the label.
    const PAGES = ["PluginCatalogSettings.tsx", "AppearanceSettings.tsx", "UpdateSettings.tsx"];
    /** Buttons, and the shared components that render the update buttons. */
    const isButton = (tag: string) =>
      tag === "Button" || tag.endsWith("Button") || tag === "ReleaseNotesToggle";
    const inRowActions = (node: ts.Node): boolean => {
      for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if (ts.isJsxAttribute(n) && n.name.getText() === "actions") {
          const owner = n.parent.parent;
          return (
            (ts.isJsxOpeningElement(owner) || ts.isJsxSelfClosingElement(owner)) &&
            owner.tagName.getText() === "SettingsField"
          );
        }
      }
      return false;
    };
    let found = 0;
    const offenders: string[] = [];
    for (const [file, sf] of files.filter(([name]) => PAGES.includes(name))) {
      walk(sf, (n) => {
        if (!(ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) || !isButton(tagName(n))) return;
        found++;
        if (!inRowActions(n)) offenders.push(`${where(file, sf, n)} ${tagName(n)}`);
      });
      walk(sf, (n) => {
        if (!ts.isJsxElement(n) && !ts.isJsxSelfClosingElement(n)) return;
        const cls = className(n);
        if (/__[a-z-]*actions\b/.test(cls)) offenders.push(`${where(file, sf, n)} ${cls}`);
      });
    }
    expect(found).toBeGreaterThanOrEqual(10);
    expect(offenders).toEqual([]);
  });

  it("gives every section header's add action the same secondary look (#8407)", () => {
    // A list's add action (a button with a plus) in a section header is a
    // secondary button on every page; External files once used a filled primary.
    let found = 0;
    const offenders: string[] = [];
    for (const [file, sf] of files) {
      walk(sf, (n) => {
        if (!(ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) || tagName(n) !== "Button")
          return;
        const attrs = ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes;
        const attr = (name: string) =>
          attrs.properties.find(
            (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name
          );
        if (!attr("icon")?.initializer?.getText().includes("<Plus")) return;
        let inHeader = false;
        for (let el = enclosingElement(n); el; el = enclosingElement(el)) {
          if (className(el).includes("settings-panel__section-header")) {
            inHeader = true;
            break;
          }
        }
        // The shared ExternalFileList draws its `actions` prop in a section
        // header (#9679), so a Button passed there sits in one too.
        for (let a: ts.Node | undefined = n.parent; a && !inHeader; a = a.parent) {
          if (
            ts.isJsxAttribute(a) &&
            a.name.getText() === "actions" &&
            ts.isJsxAttributes(a.parent) &&
            a.parent.parent.tagName.getText() === "ExternalFileList"
          ) {
            inHeader = true;
          }
        }
        if (!inHeader) return;
        found++;
        const variant = attr("variant")?.initializer;
        if (!variant || !ts.isStringLiteral(variant) || variant.text !== "secondary") {
          offenders.push(`${where(file, sf, n)} variant=${variant?.getText() ?? "(default)"}`);
        }
      });
    }
    expect(found).toBeGreaterThanOrEqual(3);
    expect(offenders).toEqual([]);
  });
});
