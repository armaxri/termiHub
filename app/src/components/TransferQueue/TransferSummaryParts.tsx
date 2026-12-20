import { Fragment } from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { TransferSummaryPart } from "./transferSummary";
import "./TransferQueue.css";

/** Props for {@link TransferSummaryParts}. */
export interface TransferSummaryPartsProps {
  /** The summary, from one of the `…SummaryParts` functions. */
  parts: TransferSummaryPart[];
}

/**
 * A transfer summary as text (#8310): its parts joined by ` · `, a failed count
 * led by the failure glyph (`MEANING_ICONS.failure`) in the failure tone, so a
 * failure differs from the other counts by more than its colour. The panel
 * header, the status-bar item and the file browser's line all draw it.
 */
export function TransferSummaryParts({ parts }: TransferSummaryPartsProps) {
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={part.key}>
          {i > 0 && " · "}
          {part.failed ? (
            <span className="transfer-summary__failed" data-testid="transfer-summary-failed">
              <MEANING_ICONS.failure
                size={ICON_SIZE.xs}
                className={MEANING_TONE_CLASS.failure}
                aria-hidden="true"
              />
              {part.text}
            </span>
          ) : (
            part.text
          )}
        </Fragment>
      ))}
    </>
  );
}
