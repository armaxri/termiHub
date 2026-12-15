import React, { useLayoutEffect, useRef } from "react";

import { textMeasurer } from "@/utils/textMeasure";
import { chooseUrlCut, splitUrlForTruncation } from "@/utils/urlTruncation";
import { CutName } from "./TruncatedText";
import "./ui.css";

/** Props for {@link UrlCut}. */
export interface UrlCutProps {
  /** The URL, as shown (with or without its scheme). */
  text: string;
}

/**
 * Fit `root` into its label (#6439) as {@link chooseUrlCut} decides: the
 * whole URL on one line, else without the path's middle, else the full host
 * over the path on a second line (#6503), else without the subdomains too
 * (each dropped piece drawn as a "…"). Works on the DOM directly and in
 * one go, so the label is never painted, or observed, in between.
 */
function fit(root: HTMLElement): void {
  const piece = (cls: string) => root.querySelector<HTMLElement>(`.${cls}`);
  const host = piece("url-cut__drop[data-drop=host]");
  const path = piece("url-cut__drop[data-drop=path]");
  for (const drop of [host, path]) if (drop) drop.style.width = "";
  delete root.dataset.wrap;
  const label = root.parentElement;
  if (!label) return;
  const room = label.clientWidth + 0.5;
  const measure = textMeasurer(root);
  const width = (el: HTMLElement | null) => (el ? measure(el.textContent ?? "") : 0);
  const ellipsis = measure("\u2026");
  // jsdom measures nothing: keep the whole URL.
  if (ellipsis === 0) return;
  const cut = chooseUrlCut(
    {
      head: width(piece("url-cut__head")),
      host: width(host),
      domain: width(piece("url-cut__domain")),
      path: width(path),
      last: width(piece("url-cut__last")),
      ellipsis,
      wraps: !!piece("url-cut__path"),
    },
    room
  );
  const narrow = `${(ellipsis + 0.5).toFixed(2)}px`;
  if (host && cut.dropHost) host.style.width = narrow;
  if (path && cut.dropPath) path.style.width = narrow;
  if (cut.wrap) root.dataset.wrap = "";
}

/**
 * A URL shown as a name (an HTTP monitor without one, #6439): it keeps its
 * registrable domain and its last path segment, and loses its middle —
 * `api…example.com/…/readiness`, never `api.staging…/readiness`; the full host
 * keeps a line of its own while it fits one (#6503). The whole
 * URL stays the label's text. A URL that cannot be cut this way is cut like
 * any name ({@link CutName}). Goes inside a label that clips itself and names
 * the URL in full on hover.
 */
export function UrlCut({ text }: UrlCutProps): React.ReactElement {
  const ref = useRef<HTMLSpanElement | null>(null);
  const parts = splitUrlForTruncation(text);

  useLayoutEffect(() => {
    const root = ref.current;
    const label = root?.parentElement;
    if (!root || !label) return;
    fit(root);
    if (typeof ResizeObserver === "undefined") return;
    // The label's room comes from its row; the label follows its content.
    // Refit on the next frame, never inside the callback (#6495): the fit
    // resizes the label it observes, which the browser reports as a
    // "ResizeObserver loop completed with undelivered notifications" error.
    let frame: number | null = null;
    const refit = () => {
      frame = null;
      fit(root);
    };
    const observer = new ResizeObserver(() => {
      if (frame !== null) return;
      if (typeof requestAnimationFrame !== "function") return refit();
      frame = requestAnimationFrame(refit);
    });
    observer.observe(label);
    if (label.parentElement) observer.observe(label.parentElement);
    void document.fonts?.ready?.then(() => fit(root));
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [text]);

  if (!parts) return <CutName text={text} />;
  return (
    <span ref={ref} className="url-cut">
      <span className="url-cut__head">{parts.head}</span>
      {parts.hostMiddle && (
        <span className="url-cut__drop" data-drop="host">
          {parts.hostMiddle}
        </span>
      )}
      <span className="url-cut__domain">{parts.domain}</span>
      {parts.last && (
        // The path stays together when it goes to a second line.
        <span className="url-cut__path">
          {parts.pathMiddle && (
            <span className="url-cut__drop" data-drop="path">
              {parts.pathMiddle}
            </span>
          )}
          <span className="url-cut__last">{parts.last}</span>
        </span>
      )}
    </span>
  );
}
