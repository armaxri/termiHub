/**
 * PostCSS plugin: let the in-app "Reduce motion" setting override the OS
 * `prefers-reduced-motion` preference (#6550).
 *
 * The app's stylesheets guard motion with `@media (prefers-reduced-motion: …)`
 * blocks, and a media query cannot be switched from script. So at build time
 * every such block in the app's own CSS (`app/src/**`) is rewritten against the
 * `data-reduce-motion` attribute the app sets on `<html>`
 * (`app/src/utils/reduceMotion.ts`):
 *
 * - `@media (prefers-reduced-motion: reduce) { X }` stays, but its rules no
 *   longer apply when the setting is "off"; a copy of `X` applies whenever the
 *   setting is "on", whatever the OS says.
 * - `@media (prefers-reduced-motion: no-preference) { X }` mirrors that: it no
 *   longer applies when the setting is "on", and a copy applies when it is "off".
 *
 * With no attribute (the "Follow system" default) the stylesheets behave exactly
 * as written. The scoping selectors are wrapped in `:where()` so they add no
 * specificity: each guarded rule wins or loses exactly as it did before.
 *
 * The source files are not touched, so authors keep writing plain media queries.
 */

const ATTR = "data-reduce-motion";

/** The two motion queries, and how the setting gates and forces each. */
const MODES = [
  {
    query: /\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/,
    // The OS-driven block yields to an explicit "off"; "on" forces a copy.
    gate: `:not([${ATTR}="off"])`,
    force: `[${ATTR}="on"]`,
  },
  {
    query: /\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/,
    gate: `:not([${ATTR}="on"])`,
    force: `[${ATTR}="off"]`,
  },
];

/** Scope one selector to `<html>` carrying `rootAttr` (no added specificity). */
export function scopeSelector(selector, rootAttr) {
  const trimmed = selector.trim();
  // A rule on the root itself: put the attribute on that compound.
  const rootMatch = /^(:root|html)(?![\w-])/.exec(trimmed);
  if (rootMatch) {
    return `${rootMatch[1]}:where(${rootAttr})${trimmed.slice(rootMatch[1].length)}`;
  }
  return `:where(:root${rootAttr}) ${trimmed}`;
}

/**
 * The media params left once the motion query is removed, or `null` when the
 * query is combined in a way this plugin does not rewrite (`or`, `not`, lists).
 */
export function remainingParams(params, query) {
  if (/,|\bor\b|\bnot\b|\bonly\b/.test(params)) return null;
  const parts = params.split(/\band\b/).map((p) => p.trim());
  const rest = parts.filter((p) => !query.test(p));
  if (rest.length !== parts.length - 1) return null;
  return rest.join(" and ");
}

function scopeRules(container, rootAttr) {
  container.walkRules((rule) => {
    // Keyframe steps (`from`, `50%`) are not selectors.
    if (rule.parent?.type === "atrule" && /keyframes$/i.test(rule.parent.name)) return;
    rule.selectors = rule.selectors.map((s) => scopeSelector(s, rootAttr));
  });
}

/** Whether a stylesheet is the app's own CSS (not a dependency's). */
function isAppStylesheet(root) {
  const file = root.source?.input?.file;
  if (!file) return true;
  const normalized = file.replace(/\\/g, "/");
  return normalized.includes("/src/") && !normalized.includes("/node_modules/");
}

/** The PostCSS plugin factory (wired into `app/vite.config.ts`). */
export function reducedMotionOverride() {
  return {
    postcssPlugin: "termihub-reduced-motion-override",
    Once(root) {
      if (!isAppStylesheet(root)) return;
      const blocks = [];
      root.walkAtRules("media", (atRule) => {
        const mode = MODES.find((m) => m.query.test(atRule.params));
        if (mode) blocks.push([atRule, mode]);
      });
      for (const [atRule, mode] of blocks) {
        const rest = remainingParams(atRule.params, mode.query);
        if (rest === null) continue;
        const forced = atRule.clone();
        scopeRules(atRule, mode.gate);
        scopeRules(forced, mode.force);
        if (rest === "") {
          // Unwrap: the forced copy applies at any media.
          atRule.after(forced.nodes);
        } else {
          forced.params = rest;
          atRule.after(forced);
        }
      }
    },
  };
}
reducedMotionOverride.postcss = true;
