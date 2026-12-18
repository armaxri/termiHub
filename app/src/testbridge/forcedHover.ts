/**
 * Render an element as hovered without moving the OS pointer (#5538).
 *
 * A synthetic `mouseover`/`pointerover` never sets `:hover` — only the real
 * pointer does — so a grade that needs the hovered look (the product run's
 * hovered-selected row contrast and its screenshot) either drives the real
 * pointer (`termihub_harness.os_input`, gated: it moves the user's mouse) or
 * uses this: every stylesheet rule whose selector contains `:hover` is cloned
 * into one bridge-owned `<style>` with `:hover` replaced by the
 * {@link FORCED_HOVER_ATTR} attribute, and that attribute is set on the element
 * and its ancestors (`:hover` matches the whole ancestor chain). The browser
 * then paints and computes exactly the hover rules the app ships — transitions
 * included — so `getComputedStyle` and a screenshot both show the hovered state.
 *
 * A `:hover` inside `:not(...)` (a "hide unless hovered" rule such as
 * `.item:not(:hover, :focus-within) .edit { display: none }`) still matches
 * without a real pointer, so a clone alone cannot undo it (#6246). While a hover
 * is forced, such an original rule's selector is rewritten in place so the
 * negated `:hover` becomes `:is(:hover, [data-testbridge-hover])`, and the
 * original selector is restored when the hover is cleared.
 *
 * Only ever runs in a test-bridge build. Cross-origin sheets (unreadable
 * `cssRules`) are skipped.
 */

/** The attribute that stands in for `:hover` while a hover is forced. */
export const FORCED_HOVER_ATTR = "data-testbridge-hover";
/** `id` of the bridge-owned `<style>` that holds the cloned rules. */
export const FORCED_HOVER_STYLE_ID = "testbridge-forced-hover";

const HOVER_RE = /:hover(?![\w-])/g;

/** `selector` with every `:hover` pseudo-class replaced by the attribute. */
export function forcedHoverSelector(selector: string): string {
  return selector.replace(HOVER_RE, `[${FORCED_HOVER_ATTR}]`);
}

/**
 * `selector` with every `:hover` that sits inside a `:not(...)` replaced by
 * `:is(:hover, [attr])`, so the negation also excludes a forced-hovered element;
 * `null` when the selector has no negated `:hover`.
 */
export function negatedHoverSelector(selector: string): string | null {
  // Stack of open parentheses: true when that group belongs to a `:not(`.
  const stack: boolean[] = [];
  let out = "";
  let changed = false;
  let i = 0;
  while (i < selector.length) {
    const ch = selector[i];
    if (ch === "(") {
      stack.push(/:not$/i.test(out));
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ")") {
      stack.pop();
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ":" && /^:hover(?![\w-])/.test(selector.slice(i)) && stack.includes(true)) {
      out += `:is(:hover, [${FORCED_HOVER_ATTR}])`;
      changed = true;
      i += ":hover".length;
      continue;
    }
    out += ch;
    i += 1;
  }
  return changed ? out : null;
}

/** Original rules rewritten in place by {@link forceHover}, restored on clear. */
const rewrittenRules: { rule: CSSStyleRule; selector: string }[] = [];

function readRules(sheet: CSSStyleSheet): CSSRuleList | null {
  try {
    return sheet.cssRules;
  } catch {
    return null; // cross-origin
  }
}

/**
 * The prelude of a group rule (`@media screen`, `@container tree-row
 * (max-width: 239px)`), read from its own `cssText`, or `null` for a group
 * with none. Every at-rule keeps its condition this way: cloning a hover rule
 * out of an `@container` without it applied a narrow-row rule (the tree's "…"
 * hides beside Connect, #8026) at every width while a hover was forced.
 */
export function groupRulePrelude(rule: { cssText: string }): string | null {
  const text = rule.cssText ?? "";
  const brace = text.indexOf("{");
  const prelude = (brace < 0 ? text : text.slice(0, brace)).trim();
  return prelude.startsWith("@") ? prelude : null;
}

/** The hover rules of `rules`, rewritten; group rules (`@media`, `@container`) keep their condition. */
function cloneHoverRules(rules: CSSRuleList): string[] {
  const out: string[] = [];
  for (const rule of Array.from(rules)) {
    const style = rule as CSSStyleRule;
    if (typeof style.selectorText === "string") {
      if (HOVER_RE.test(style.selectorText)) {
        out.push(`${forcedHoverSelector(style.selectorText)} { ${style.style.cssText} }`);
        const negated = negatedHoverSelector(style.selectorText);
        if (negated !== null) {
          rewrittenRules.push({ rule: style, selector: style.selectorText });
          style.selectorText = negated;
        }
      }
      HOVER_RE.lastIndex = 0;
      continue;
    }
    const group = rule as CSSGroupingRule;
    if (group.cssRules) {
      const inner = cloneHoverRules(group.cssRules);
      if (inner.length === 0) continue;
      const prelude = groupRulePrelude(group);
      out.push(prelude ? `${prelude} { ${inner.join("\n")} }` : inner.join("\n"));
    }
  }
  return out;
}

/** Remove a forced hover (attribute and cloned rules) from `doc`. */
export function clearForcedHover(doc: Document): void {
  for (const node of Array.from(doc.querySelectorAll(`[${FORCED_HOVER_ATTR}]`))) {
    node.removeAttribute(FORCED_HOVER_ATTR);
  }
  doc.getElementById(FORCED_HOVER_STYLE_ID)?.remove();
  for (const { rule, selector } of rewrittenRules.splice(0).reverse()) {
    rule.selectorText = selector;
  }
}

/**
 * Force `element` (and its ancestors) into the hovered state; returns how many
 * `:hover` rules now apply through the attribute. Replaces any earlier forced hover.
 */
export function forceHover(element: Element): number {
  const doc = element.ownerDocument;
  clearForcedHover(doc);
  const rules: string[] = [];
  for (const sheet of Array.from(doc.styleSheets)) {
    const list = readRules(sheet as CSSStyleSheet);
    if (list) rules.push(...cloneHoverRules(list));
  }
  const style = doc.createElement("style");
  style.id = FORCED_HOVER_STYLE_ID;
  style.textContent = rules.join("\n");
  doc.head.append(style);
  for (let node: Element | null = element; node; node = node.parentElement) {
    node.setAttribute(FORCED_HOVER_ATTR, "");
  }
  return rules.length;
}
