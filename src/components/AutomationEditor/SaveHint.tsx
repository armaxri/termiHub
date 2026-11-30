/**
 * The automation editor's footer note (A-023). The parts of the save hint that
 * point at something to fix are links that go there: the step to fix (#6183,
 * editor-4) and the name (#6249, R-008).
 */
import { Fragment, type ReactNode } from "react";

/** A phrase of the note that is a link, and what it does. */
export interface SaveHintLink {
  phrase: string;
  onActivate: () => void;
  testId: string;
}

/** Props of {@link SaveHint}. */
export interface SaveHintProps {
  note: string;
  /** Phrases of `note` to render as links; a phrase it does not hold is left out. */
  links: readonly SaveHintLink[];
}

/** The note, with each phrase of `links` (first occurrence) a link button. */
export function SaveHint({ note, links }: SaveHintProps) {
  const parts: ReactNode[] = [];
  let rest = note;
  const ordered = links
    .filter((link) => note.includes(link.phrase))
    .sort((a, b) => note.indexOf(a.phrase) - note.indexOf(b.phrase));
  for (const link of ordered) {
    const at = rest.indexOf(link.phrase);
    if (at < 0) continue;
    parts.push(rest.slice(0, at));
    parts.push(
      <button
        type="button"
        className="automation-editor__footer-fix"
        onClick={link.onActivate}
        data-testid={link.testId}
      >
        {link.phrase}
      </button>
    );
    rest = rest.slice(at + link.phrase.length);
  }
  parts.push(rest);
  return (
    <span className="automation-editor__footer-note" data-testid="automation-editor-footer-note">
      {parts.map((part, index) => (
        <Fragment key={index}>{part}</Fragment>
      ))}
    </span>
  );
}
