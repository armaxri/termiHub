/**
 * Gallery of names cut among their siblings (#6452, #6471): the real
 * `CutName`, fed two names that part late (`… production cluster`,
 * `… staging cluster`), in labels from roomy down to narrower than the
 * sibling-aware tail itself. A tail that keeps the word the names part by is
 * longer than the plain one; where it would leave the head no room for its
 * first character and "…" (`Kproduction cluster`), the name is cut as it is
 * alone. A name whose tail keeps several short words (`build-primary-eu-west`)
 * gives them up one at a time (#9979). Each cut name shows itself in full in the shared tooltip (#6462).
 * Audited, hovered and screenshotted by tests/visual/nameCuts.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { CutName, TooltipProvider } from "../../../app/src/components/ui";

applyTheme("dark");

const PROD = "Kubernetes exec for the Frankfurt production cluster";
const STAGING = "Kubernetes exec for the Frankfurt staging cluster";
const SIBLINGS = [PROD, STAGING];
/** Label widths in CSS pixels, from roomy to narrower than `production cluster`. */
const WIDTHS = [360, 240, 200, 180, 170, 160, 150, 140, 130, 120, 110];
/**
 * A name whose tail keeps several short words (#9979): it gives them up one
 * at a time (`eu-west`, `west`), never squeezing its head to a stray glyph.
 */
const WORD_TAIL = "build-primary-eu-west";
const WORD_TAIL_WIDTHS = [200, 140, 110, 86, 70];

function Gallery(): React.ReactElement {
  return (
    <div
      data-testid="sibling-cuts-gallery"
      style={{ display: "grid", gap: 6, padding: 12, width: 380, fontSize: 13 }}
    >
      {WIDTHS.flatMap((width) =>
        SIBLINGS.map((name) => (
          <div
            key={`${width}-${name}`}
            className="sibling-cuts__row"
            data-width={width}
            title={name}
            style={{
              display: "flex",
              width,
              overflow: "hidden",
              whiteSpace: "nowrap",
              color: "var(--text-primary)",
              outline: "1px dashed var(--border-primary, #444)",
            }}
          >
            <CutName text={name} siblings={SIBLINGS} tooltip />
          </div>
        ))
      )}
      {WORD_TAIL_WIDTHS.map((width) => (
        <div
          key={`word-tail-${width}`}
          className="word-tail-cuts__row"
          data-width={width}
          title={WORD_TAIL}
          style={{
            display: "flex",
            width,
            overflow: "hidden",
            whiteSpace: "nowrap",
            color: "var(--text-primary)",
            outline: "1px dashed var(--border-primary, #444)",
          }}
        >
          <CutName text={WORD_TAIL} tooltip />
        </div>
      ))}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Gallery />
  </TooltipProvider>
);
