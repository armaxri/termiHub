import { t } from "@/i18n/catalog";
import "./ui.css";

/** One "Show only" chip: what it narrows to, and its count in words. */
export interface ShowOnlyChip<T extends string> {
  id: T;
  /** "2 errors", "1 stopped". */
  label: string;
}

/** Props of {@link ShowOnlyChips}. */
export interface ShowOnlyChipsProps<T extends string> {
  chips: readonly ShowOnlyChip<T>[];
  /** Which chip narrows the list; `null` shows all of it. */
  only: T | null;
  onOnly: (only: T | null) => void;
  /** The test id of one chip. */
  chipTestId: (id: T) => string;
  "data-testid": string;
}

/**
 * The numbers of a list, as chips (#6063, #6068): pressing one shows only its
 * rows, pressing it again shows all. One implementation for every list that is
 * narrowed by its counts: the Services' health and the Automation History's
 * outcomes (#9308).
 */
export function ShowOnlyChips<T extends string>({
  chips,
  only,
  onOnly,
  chipTestId,
  ...rest
}: ShowOnlyChipsProps<T>) {
  return (
    <div
      className="ui-show-only"
      role="group"
      aria-label={t("service.counts.label")}
      data-testid={rest["data-testid"]}
    >
      {chips.map((chip) => (
        <button
          key={chip.id}
          type="button"
          className="ui-show-only__chip"
          aria-pressed={only === chip.id}
          onClick={() => onOnly(only === chip.id ? null : chip.id)}
          data-testid={chipTestId(chip.id)}
        >
          {chip.label}
        </button>
      ))}
    </div>
  );
}

/** Props of {@link ShowOnlyShown}. */
export interface ShowOnlyShownProps {
  /** What the list shows now: "Only errors." */
  label: string;
  /** Show the whole list again. */
  onShowAll: () => void;
  showAllTestId: string;
  "data-testid": string;
}

/** The line under narrowed rows that says what shows, with "Show all" (#8570). */
export function ShowOnlyShown({ label, onShowAll, showAllTestId, ...rest }: ShowOnlyShownProps) {
  return (
    <div className="ui-show-only-shown" data-testid={rest["data-testid"]}>
      <span>{label}</span>
      <button
        type="button"
        className="ui-show-only-shown__all"
        onClick={onShowAll}
        data-testid={showAllTestId}
      >
        {t("service.only.all")}
      </button>
    </div>
  );
}
