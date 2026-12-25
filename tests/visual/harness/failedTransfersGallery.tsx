/**
 * Gallery of failed Transfers rows (#6543, after #6522): the real
 * `TransferEntryRow`, wide (the Transfers panel) at a comfortable and a narrow
 * width, and compact (the remote-desktop files list), in the
 * theme named by `?theme=` (`dark` default, `light`, `solarized-dark`,
 * `solarized-light`), with a cancelled row besides (#8316). Audited and
 * screenshotted by
 * tests/visual/failedTransfers.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/TransferQueue/TransferQueue.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { TransferEntryRow } from "../../../app/src/components/TransferQueue/TransferEntry";
import type { TransferEntry } from "../../../app/src/types/transfer";
import { CANCELLED_TRANSFER, FAILED_TRANSFERS } from "./failedTransfers";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"];
const requested = new URLSearchParams(location.search).get("theme") ?? "dark";
const theme = THEMES.includes(requested) ? requested : "dark";
applyTheme(theme);

/** One list of rows to render. */
interface RowCell {
  id: string;
  title: string;
  width: number;
  compact: boolean;
}

const CELLS: RowCell[] = [
  // The panel is docked across the window: 1280 is the default window, 800 the minimum.
  { id: "wide", title: "Transfers panel, default window", width: 1280, compact: false },
  { id: "wide-narrow", title: "Transfers panel, minimum window", width: 800, compact: false },
  { id: "compact", title: "Compact rows", width: 300, compact: true },
];

const ENTRIES = [...Object.values(FAILED_TRANSFERS), CANCELLED_TRANSFER] as TransferEntry[];
const NAMES = ENTRIES.map((e) => e.name);
const noop = () => {};

function Cell({ cell }: { cell: RowCell }) {
  const rows = ENTRIES.map((entry, index) => (
    <TransferEntryRow
      key={entry.id}
      entry={entry}
      compact={cell.compact}
      siblingNames={NAMES}
      // Rows to two hosts name theirs before the folder (#8806).
      host={index % 2 === 0 ? "deploy@build-box (SFTP)" : "Web server (agent)"}
      onPause={noop}
      onResume={noop}
      onCancel={noop}
      onRetry={noop}
      onRemove={noop}
    />
  ));
  return (
    <figure className="ftg-cell" data-testid={`ftg-cell-${cell.id}`}>
      <figcaption className="ftg-caption">
        {cell.title} · {cell.width}px
      </figcaption>
      <div
        className={
          cell.compact
            ? "ftg-compact transfer-grid transfer-grid--compact"
            : "transfer-queue"
        }
        style={{ width: cell.width }}
      >
        {cell.compact ? rows : <div className="transfer-queue__list ftg-list">{rows}</div>}
      </div>
    </figure>
  );
}

const GALLERY_CSS = `
  body { font-family: var(--font-family); color: var(--text-primary); background: var(--bg-primary); }
  .ftg { display: flex; flex-direction: column; gap: 20px; padding: 48px 20px 20px; width: max-content; background: var(--bg-primary); }
  .ftg-cell { margin: 0; }
  .ftg-caption { font-size: 12px; color: var(--text-secondary); margin: 0 0 6px; }
  .ftg-list { max-height: none; }
  .ftg-compact { display: flex; flex-direction: column; gap: var(--spacing-xs); padding: var(--spacing-xs) var(--spacing-sm); background: var(--bg-secondary); }
`;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <style>{GALLERY_CSS}</style>
    <TooltipProvider>
      <div className="ftg" data-testid="failed-transfers-gallery" data-theme={theme}>
        {CELLS.map((c) => (
          <Cell key={c.id} cell={c} />
        ))}
      </div>
    </TooltipProvider>
  </React.StrictMode>
);
