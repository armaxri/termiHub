import { Fragment, useMemo, type ReactNode } from "react";
import { toast } from "@/components/ui";
import { ExternalMark } from "@/components/ui/ExternalMark";
import { safeOpenExternal } from "@/utils/safeOpenExternal";
import { parseReleaseNotes, type NotesBlock, type NotesInline } from "./releaseNotesMarkdown";
import "./ReleaseNotes.css";

/** Props for {@link ReleaseNotes}. */
export interface ReleaseNotesProps {
  /** The release body as the update feed sends it (markdown). */
  notes: string;
  /** Element id, for the toggle's `aria-controls`. */
  id?: string;
  /** Accessible name of the scroll box, e.g. "What's new in v0.2.0". */
  label: string;
  "data-testid"?: string;
}

/** Open a notes link in the browser; say so when it can't open. */
async function openLink(href: string): Promise<void> {
  try {
    if (await safeOpenExternal(href)) return;
  } catch {
    // Same failure line as a refused scheme, below.
  }
  toast.failure({
    title: "Couldn't open the link",
    reason: "The browser didn't open it.",
    testId: "release-notes-link-error-toast",
  });
}

function renderInline(runs: NotesInline[]): ReactNode {
  return runs.map((run, i) => {
    switch (run.kind) {
      case "strong":
        return <strong key={i}>{run.text}</strong>;
      case "emphasis":
        return <em key={i}>{run.text}</em>;
      case "code":
        return (
          <code key={i} className="release-notes__code">
            {run.text}
          </code>
        );
      case "link":
        // A link leaves termiHub: the one shared mark after its text and
        // "(opens in browser)", as Buttons and menu rows say it (#9137).
        return (
          <a
            key={i}
            className="release-notes__link"
            href={run.href}
            onClick={(e) => {
              e.preventDefault();
              void openLink(run.href);
            }}
          >
            {run.text}
            <ExternalMark />
          </a>
        );
      default:
        return <Fragment key={i}>{run.text}</Fragment>;
    }
  });
}

function renderBlock(block: NotesBlock, i: number): ReactNode {
  switch (block.kind) {
    case "heading":
      return (
        <p
          key={i}
          role="heading"
          // The popup and the page put the notes under their own title.
          aria-level={Math.min(6, block.level + 2)}
          className={`release-notes__heading release-notes__heading--${block.level <= 2 ? "major" : "minor"}`}
        >
          {renderInline(block.inline)}
        </p>
      );
    case "list": {
      const items = block.items.map((item, j) => <li key={j}>{renderInline(item)}</li>);
      return block.ordered ? (
        <ol key={i} className="release-notes__list">
          {items}
        </ol>
      ) : (
        <ul key={i} className="release-notes__list">
          {items}
        </ul>
      );
    }
    default:
      return (
        <p key={i} className="release-notes__paragraph">
          {renderInline(block.inline)}
        </p>
      );
  }
}

/**
 * A release's notes as formatted text (#8575): headings, lists and links that
 * open in the browser, in a scroll box. The one way release notes show — the
 * update popup and Settings ▸ Updates both use it (same look, same code).
 *
 * Rendered from `marked`'s tokens into React elements, never as HTML. The box
 * is focusable so its text can be scrolled from the keyboard.
 */
export function ReleaseNotes({ notes, id, label, "data-testid": testId }: ReleaseNotesProps) {
  const blocks = useMemo(() => parseReleaseNotes(notes), [notes]);
  if (blocks.length === 0) return null;
  return (
    <div
      id={id}
      className="release-notes"
      role="group"
      aria-label={label}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll box: focusable so the keyboard can scroll long notes (axe scrollable-region-focusable)
      tabIndex={0}
      data-testid={testId}
    >
      {blocks.map(renderBlock)}
    </div>
  );
}
