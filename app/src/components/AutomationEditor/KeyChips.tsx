import { Fragment, type ReactNode } from "react";
import { KeyCap } from "@/components/ui/KeyCap";
import { keyTokens } from "./keysFormat";

/** Props of {@link KeyChips}. */
export interface KeyChipsProps {
  /** The raw input, as a step types it. */
  data: string;
  /** Show at most this many characters of text and keys, then "…". */
  maxLength?: number;
  className?: string;
  id?: string;
  "aria-hidden"?: boolean;
  "data-testid"?: string;
}

/**
 * Keys as they read (#6212): printable text as it is, and each key without a
 * letter as one named chip (Enter, Ctrl+C, ↑). A screen reader hears the keys
 * as words between spaces: "ls Enter".
 */
export function KeyChips({ data, maxLength = 80, className, ...rest }: KeyChipsProps) {
  let left = maxLength;
  const shown: ReactNode[] = [];
  for (const [i, token] of keyTokens(data).entries()) {
    if (left <= 0) {
      shown.push(<Fragment key="more">…</Fragment>);
      break;
    }
    if (token.kind === "text") {
      const text = token.text.length > left ? `${token.text.slice(0, left)}…` : token.text;
      left -= token.text.length;
      shown.push(<Fragment key={i}>{text}</Fragment>);
      if (left < 0) break;
      continue;
    }
    left -= token.name.length;
    shown.push(
      <KeyCap key={i} className="key-chip" data-key={token.name}>
        {/* Spaces apart for a screen reader; the chip's margin parts them on screen. */}
        <span className="sr-only"> </span>
        {token.spoken === token.name ? (
          token.name
        ) : (
          <>
            <span aria-hidden="true">{token.name}</span>
            <span className="sr-only">{token.spoken}</span>
          </>
        )}
        <span className="sr-only"> </span>
      </KeyCap>
    );
  }
  return (
    <span className={["key-chips", className].filter(Boolean).join(" ")} {...rest}>
      {shown}
    </span>
  );
}
