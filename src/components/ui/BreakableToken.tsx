import React from "react";
import { breakAtJoints } from "@/utils/breakAtJoints";
import "./ui.css";

/** Props for {@link BreakableToken}. */
export interface BreakableTokenProps {
  /** The text: a path, host or URL, or a sentence holding them. */
  text: string;
  /** Extra class(es) appended to `ui-wrap-token`. */
  className?: string;
  /** Test hook for the span. */
  "data-testid"?: string;
}

/**
 * Text whose long paths, hosts and URLs wrap only at their joints (#6392):
 * after `/ \ - _ . : @`, never inside `kubernetes` or `example`. A `<wbr>`
 * marks each joint ({@link breakAtJoints}); `ui-wrap-token` breaks a part
 * between two joints only when that part alone is wider than the line.
 */
export function BreakableToken({
  text,
  className,
  "data-testid": testId,
}: BreakableTokenProps): React.ReactElement {
  const pieces = breakAtJoints(text);
  return (
    <span
      className={["ui-wrap-token", className ?? ""].filter(Boolean).join(" ")}
      data-testid={testId}
    >
      {pieces.map((piece, i) => (
        <React.Fragment key={i}>
          {i > 0 && <wbr />}
          {piece}
        </React.Fragment>
      ))}
    </span>
  );
}
