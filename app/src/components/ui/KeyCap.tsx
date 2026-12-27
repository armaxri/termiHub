import type { HTMLAttributes, ReactNode } from "react";
import { CHORD_STEP_SEPARATOR } from "@/services/keybindings";
import "./KeyCap.css";

/** Props of {@link KeyCap}. */
export interface KeyCapProps extends HTMLAttributes<HTMLElement> {
  /** The key as it reads on screen: `Ctrl+K`, `Enter`, `↑`. */
  children: ReactNode;
  /** Test hook, e.g. for a key chip's `data-key`. */
  "data-key"?: string;
  "data-testid"?: string;
}

/**
 * One key shown as a small boxed chip (#9413). Every key cap in the app is this
 * `<kbd>`, so the same key looks the same wherever it appears: the shortcuts
 * overlay, the empty window, the remote desktop hints, the automation key
 * chips and the terminal leave chip. A raw `<kbd>` elsewhere fails
 * `test/keyCapGuard.test.ts`.
 *
 * Menus and palette rows keep plain-text accelerators (the platform menu
 * convention); they are not key caps.
 */
export function KeyCap({ children, className, ...rest }: KeyCapProps) {
  return (
    <kbd className={["ui-keycap", className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </kbd>
  );
}

/** The steps of a formatted binding: `Cmd+K, then Cmd+S` gives two steps. */
export function shortcutSteps(keys: string): string[] {
  return keys.split(CHORD_STEP_SEPARATOR).filter((step) => step.length > 0);
}

/** Props of {@link Shortcut}. */
export interface ShortcutProps {
  /** A formatted binding, as `formatBindingForDisplay` gives it. */
  keys: string;
  className?: string;
  "data-testid"?: string;
}

/**
 * A formatted binding as key caps (#9413): one {@link KeyCap} per chord step,
 * the steps joined by ", then " as plain text, so `Cmd+K, then Cmd+S` reads
 * the same as text and shows two caps.
 */
export function Shortcut({ keys, className, ...rest }: ShortcutProps) {
  const steps = shortcutSteps(keys);
  return (
    <span className={["ui-shortcut", className].filter(Boolean).join(" ")} {...rest}>
      {steps.map((step, i) => (
        <span key={i}>
          {i > 0 && CHORD_STEP_SEPARATOR}
          <KeyCap>{step}</KeyCap>
        </span>
      ))}
    </span>
  );
}
